// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PayeeRegistry - "Confirmation of Payee" for on-chain payments
/// @notice A payee claims a unique public display name for their wallet. Payers
///         check name <-> address before sending money. Optionally a payee can
///         commit to a future ML-DSA-65 public key (hash only) so identities are
///         ready for hybrid signatures when Aevum publishes the precompiles.
/// @dev    Names are matched case-insensitively on ASCII letters (normalised on
///         registration) and must be 3..64 bytes of printable ASCII. Lookalike
///         (homoglyph) names are prevented by the ASCII-only rule.
///         A payee can also link an ERC-8004 identity (any ERC-8004 Identity Registry): the link is
///         accepted only if that identity's verified `agentWallet` is the payee's wallet, and its
///         validity is re-checked live on every read (it breaks if the identity is transferred).
interface IERC8004Identity {
    function getAgentWallet(uint256 agentId) external view returns (address);
}

contract PayeeRegistry {
    struct Payee {
        address wallet;
        string name; // as written by the payee (display form)
        bytes32 pqKeyCommitment; // keccak256 of a future ML-DSA-65 public key, or 0
        uint64 registeredAt;
        bool active;
    }

    error InvalidName();
    error NameTaken();
    error AlreadyRegistered();
    error NotRegistered();
    error IdentityMismatch();

    struct IdentityLink {
        address identityRegistry;
        uint256 agentId;
    }

    event PayeeRegistered(address indexed wallet, bytes32 indexed nameKey, string name);
    event PayeeDeactivated(address indexed wallet, bytes32 indexed nameKey);
    event PqKeyCommitted(address indexed wallet, bytes32 commitment);
    event IdentityLinked(address indexed wallet, address indexed identityRegistry, uint256 indexed agentId);
    event IdentityUnlinked(address indexed wallet);

    mapping(address => Payee) private _payees;
    mapping(bytes32 => address) public walletOfNameKey;
    mapping(address => IdentityLink) private _identity;

    function register(string calldata name, bytes32 pqKeyCommitment) external {
        if (_payees[msg.sender].wallet != address(0)) revert AlreadyRegistered();
        bytes32 key = nameKey(name); // reverts on invalid
        if (walletOfNameKey[key] != address(0)) revert NameTaken();
        walletOfNameKey[key] = msg.sender;
        _payees[msg.sender] = Payee(msg.sender, name, pqKeyCommitment, uint64(block.timestamp), true);
        emit PayeeRegistered(msg.sender, key, name);
        if (pqKeyCommitment != bytes32(0)) emit PqKeyCommitted(msg.sender, pqKeyCommitment);
    }

    /// @notice Retire the identity. The name stays reserved (cannot be re-claimed by someone else).
    function deactivate() external {
        Payee storage p = _payees[msg.sender];
        if (p.wallet == address(0)) revert NotRegistered();
        p.active = false;
        emit PayeeDeactivated(msg.sender, nameKey(p.name));
    }

    function setPqKeyCommitment(bytes32 commitment) external {
        Payee storage p = _payees[msg.sender];
        if (p.wallet == address(0)) revert NotRegistered();
        p.pqKeyCommitment = commitment;
        emit PqKeyCommitted(msg.sender, commitment);
    }

    /// @notice Link an ERC-8004 identity whose verified agentWallet is msg.sender.
    function linkIdentity(address identityRegistry, uint256 agentId) external {
        if (_payees[msg.sender].wallet == address(0)) revert NotRegistered();
        if (IERC8004Identity(identityRegistry).getAgentWallet(agentId) != msg.sender) revert IdentityMismatch();
        _identity[msg.sender] = IdentityLink(identityRegistry, agentId);
        emit IdentityLinked(msg.sender, identityRegistry, agentId);
    }

    function unlinkIdentity() external {
        delete _identity[msg.sender];
        emit IdentityUnlinked(msg.sender);
    }

    /// @notice The linked ERC-8004 identity and whether it still points at this wallet right now.
    function identityOf(address wallet) external view returns (address identityRegistry, uint256 agentId, bool valid) {
        IdentityLink memory l = _identity[wallet];
        identityRegistry = l.identityRegistry;
        agentId = l.agentId;
        if (identityRegistry != address(0)) {
            try IERC8004Identity(identityRegistry).getAgentWallet(agentId) returns (address w) {
                valid = w == wallet;
            } catch {}
        }
    }

    function payeeOf(address wallet) external view returns (Payee memory) {
        return _payees[wallet];
    }

    function resolve(string calldata name) external view returns (address wallet, bool active) {
        wallet = walletOfNameKey[nameKey(name)];
        active = wallet != address(0) && _payees[wallet].active;
    }

    /// @notice The core check: does `wallet` really belong to `name`, and is it active?
    function confirm(address wallet, string calldata name) external view returns (bool) {
        return isConfirmed(wallet, nameKey(name));
    }

    function isConfirmed(address wallet, bytes32 key) public view returns (bool) {
        Payee storage p = _payees[wallet];
        return p.active && p.wallet == wallet && walletOfNameKey[key] == wallet;
    }

    /// @notice Normalised, case-insensitive key for a name. Reverts if invalid.
    function nameKey(string memory name) public pure returns (bytes32) {
        bytes memory b = bytes(name);
        if (b.length < 3 || b.length > 64) revert InvalidName();
        for (uint256 i; i < b.length; ++i) {
            uint8 c = uint8(b[i]);
            if (c < 0x20 || c > 0x7e) revert InvalidName();
            if (c >= 0x41 && c <= 0x5a) b[i] = bytes1(c + 32);
        }
        // leading/trailing space would allow visual duplicates
        if (b[0] == 0x20 || b[b.length - 1] == 0x20) revert InvalidName();
        return keccak256(b);
    }
}
