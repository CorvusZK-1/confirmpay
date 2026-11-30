// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20Auth} from "./IERC3009.sol";
import {PayeeRegistry} from "./PayeeRegistry.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

/// @title ConfirmPay - invoices paid in tUSD8 with name confirmation and a recall window
/// @notice Flow: registered payee creates invoice -> payer pays (name must match the
///         registry) -> funds are HELD for `holdSeconds` -> payer may recall during the
///         hold -> after the hold, anyone can release to the payee. The payee may
///         `reject` (refund) at any time while held. Each invoice is paid at most once,
///         for the exact amount, by the intended payer (if one is named).
///         Gasless take-back: the payer can sign an EIP-712 `Recall` and a relayer submits `recallWithSig`.
contract ConfirmPay is EIP712 {
    enum Status { None, Open, Held, Released, Recalled, Cancelled, Refunded }

    struct Invoice {
        address payee;
        address payer; // 0 = anyone may pay
        uint128 amount; // tUSD8 units (6 decimals)
        uint64 payBy; // invoice expires if unpaid after this time
        Status status;
        uint64 holdEnd; // set on payment
        address paidBy;
        bytes32 refHash; // hash of off-chain invoice details (memo, line items)
    }

    /// @dev Signed EIP-3009 authorization fields (value/to/nonce are fixed by the contract).
    struct Auth {
        address from;
        uint256 validAfter;
        uint256 validBefore;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    IERC20Auth public immutable token;
    PayeeRegistry public immutable registry;
    uint64 public immutable holdSeconds;
    uint64 public constant MAX_HOLD = 7 days;

    mapping(bytes32 => Invoice) public invoices;

    error NotPayee();
    error BadAmount();
    error BadExpiry();
    error Exists();
    error WrongStatus();
    error Expired();
    error NotAuthorizedPayer();
    error NameMismatch();
    error HoldActive();
    error HoldOver();
    error NotPaidBy();
    error TransferFailed();
    error BadSignature();
    error SignatureExpired();

    bytes32 public constant RECALL_TYPEHASH = keccak256("Recall(bytes32 id,uint256 deadline)");

    event InvoiceCreated(bytes32 indexed id, address indexed payee, address indexed payer, uint256 amount, uint64 payBy, bytes32 refHash);
    event InvoiceCancelled(bytes32 indexed id);
    event Held(bytes32 indexed id, address indexed payer, address indexed payee, uint256 amount, uint64 holdEnd, bytes32 receiptHash);
    event Recalled(bytes32 indexed id, address indexed payer, uint256 amount);
    event Rejected(bytes32 indexed id, address indexed payee, uint256 amount);
    event Released(bytes32 indexed id, address indexed payee, uint256 amount, bytes32 receiptHash);

    constructor(IERC20Auth _token, PayeeRegistry _registry, uint64 _holdSeconds) EIP712("ConfirmPay", "1") {
        require(_holdSeconds > 0 && _holdSeconds <= MAX_HOLD, "hold");
        token = _token;
        registry = _registry;
        holdSeconds = _holdSeconds;
    }

    /// @notice Invoice id is bound to the payee, so nobody can squat another vendor's ids.
    function invoiceId(address payee, bytes32 salt) public pure returns (bytes32) {
        return keccak256(abi.encode(payee, salt));
    }

    /// @notice Binds an EIP-3009 signature to exactly one invoice.
    function authorizationNonce(bytes32 id) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), block.chainid, id));
    }

    // ---------------------------------------------------------------- payee side

    function createInvoice(bytes32 salt, address payer, uint128 amount, uint64 payBy, bytes32 refHash)
        external
        returns (bytes32 id)
    {
        if (!registry.payeeOf(msg.sender).active) revert NotPayee();
        if (amount == 0) revert BadAmount();
        if (payBy <= block.timestamp) revert BadExpiry();
        id = invoiceId(msg.sender, salt);
        if (invoices[id].status != Status.None) revert Exists();
        invoices[id] = Invoice(msg.sender, payer, amount, payBy, Status.Open, 0, address(0), refHash);
        emit InvoiceCreated(id, msg.sender, payer, amount, payBy, refHash);
    }

    function cancelInvoice(bytes32 id) external {
        Invoice storage inv = invoices[id];
        if (msg.sender != inv.payee) revert NotPayee();
        if (inv.status != Status.Open) revert WrongStatus();
        inv.status = Status.Cancelled;
        emit InvoiceCancelled(id);
    }

    /// @notice Payee declines a held payment (wrong invoice, duplicate): money goes back to the payer.
    function reject(bytes32 id) external {
        Invoice storage inv = invoices[id];
        if (msg.sender != inv.payee) revert NotPayee();
        if (inv.status != Status.Held) revert WrongStatus();
        inv.status = Status.Refunded;
        _send(inv.paidBy, inv.amount);
        emit Rejected(id, inv.payee, inv.amount);
    }

    // ---------------------------------------------------------------- payer side

    /// @notice Standard path (payer pays gas): approve first, then call.
    /// @param expectedNameKey registry.nameKey("Acme Roofing") - what the payer SAW on the payee card.
    function pay(bytes32 id, bytes32 expectedNameKey) external {
        Invoice storage inv = _payable(id, msg.sender, expectedNameKey);
        if (!token.transferFrom(msg.sender, address(this), inv.amount)) revert TransferFailed();
        _hold(id, inv, msg.sender);
    }

    /// @notice Gasless path: payer signed an EIP-3009 ReceiveWithAuthorization (to = this contract,
    ///         nonce = authorizationNonce(id)); anyone (the relayer) can submit it.
    function payWithAuthorization(bytes32 id, bytes32 expectedNameKey, Auth calldata a) external {
        Invoice storage inv = _payable(id, a.from, expectedNameKey);
        bytes32 nonce = authorizationNonce(id);
        uint256 amount = inv.amount;
        token.receiveWithAuthorization(a.from, address(this), amount, a.validAfter, a.validBefore, nonce, a.v, a.r, a.s);
        _hold(id, inv, a.from);
    }

    /// @notice Payer takes the money back during the hold window.
    function recall(bytes32 id) external {
        _recall(id, msg.sender);
    }

    /// @notice Gasless take-back: anyone (the relayer) submits the payer's signed Recall(id, deadline).
    ///         Money always goes back to the payer; the signature only works for that one invoice.
    function recallWithSig(bytes32 id, uint256 deadline, bytes calldata signature) external {
        if (block.timestamp > deadline) revert SignatureExpired();
        address payer = invoices[id].paidBy;
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(RECALL_TYPEHASH, id, deadline)));
        if (payer == address(0) || !SignatureChecker.isValidSignatureNow(payer, digest, signature)) revert BadSignature();
        _recall(id, payer);
    }

    function _recall(bytes32 id, address caller) internal {
        Invoice storage inv = invoices[id];
        if (inv.status != Status.Held) revert WrongStatus();
        if (caller != inv.paidBy) revert NotPaidBy();
        if (block.timestamp >= inv.holdEnd) revert HoldOver();
        inv.status = Status.Recalled;
        _send(inv.paidBy, inv.amount);
        emit Recalled(id, inv.paidBy, inv.amount);
    }

    // ---------------------------------------------------------------- anyone

    /// @notice After the hold, anyone can push the money to the payee.
    function release(bytes32 id) external {
        Invoice storage inv = invoices[id];
        if (inv.status != Status.Held) revert WrongStatus();
        if (block.timestamp < inv.holdEnd) revert HoldActive();
        inv.status = Status.Released;
        _send(inv.payee, inv.amount);
        emit Released(id, inv.payee, inv.amount, receiptHash(id));
    }

    /// @notice Hash of the whole record. Designed to be attested later with a hybrid/ML-DSA signature.
    function receiptHash(bytes32 id) public view returns (bytes32) {
        Invoice storage inv = invoices[id];
        return keccak256(
            abi.encode(block.chainid, address(this), id, inv.payee, inv.paidBy, inv.amount, inv.refHash, inv.holdEnd)
        );
    }

    // ---------------------------------------------------------------- internals

    function _payable(bytes32 id, address payer, bytes32 expectedNameKey) internal view returns (Invoice storage inv) {
        inv = invoices[id];
        if (inv.status != Status.Open) revert WrongStatus();
        if (block.timestamp > inv.payBy) revert Expired();
        if (inv.payer != address(0) && inv.payer != payer) revert NotAuthorizedPayer();
        // Confirmation of Payee: the name the payer saw must be the registered, active name of the payee.
        if (!registry.isConfirmed(inv.payee, expectedNameKey)) revert NameMismatch();
    }

    function _hold(bytes32 id, Invoice storage inv, address payer) internal {
        inv.status = Status.Held;
        inv.paidBy = payer;
        inv.holdEnd = uint64(block.timestamp) + holdSeconds;
        emit Held(id, payer, inv.payee, inv.amount, inv.holdEnd, receiptHash(id));
    }

    function _send(address to, uint256 amount) internal {
        if (!token.transfer(to, amount)) revert TransferFailed();
    }
}
