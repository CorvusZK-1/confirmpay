// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ConfirmPayTest} from "./ConfirmPay.t.sol";
import {ConfirmPay} from "../src/ConfirmPay.sol";
import {PayeeRegistry} from "../src/PayeeRegistry.sol";
import {IdentityRegistry8004} from "../src/IdentityRegistry8004.sol";
import {MessageHashUtils} from "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";

/// Gasless take-back (recallWithSig) and ERC-8004 identity linking.
contract ExtensionsTest is ConfirmPayTest {
    IdentityRegistry8004 ids;
    uint256 vendorPk = 0xB0B;
    address vendor2;

    function setUp() public override {
        super.setUp();
        ids = new IdentityRegistry8004();
        vendor2 = vm.addr(vendorPk);
    }

    // ---------------------------------------------------------------- recallWithSig
    function _domainSep() internal view returns (bytes32) {
        return keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("ConfirmPay"), keccak256("1"), block.chainid, address(cp)));
    }

    function _recallSig(uint256 pk, bytes32 id, uint256 deadline) internal view returns (bytes memory) {
        bytes32 digest = MessageHashUtils.toTypedDataHash(_domainSep(), keccak256(abi.encode(cp.RECALL_TYPEHASH(), id, deadline)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _paid() internal returns (bytes32 id) {
        id = _invoice();
        vm.prank(payer);
        cp.pay(id, KEY);
    }

    function test_recallWithSig_refundsPayer_relayerPaysGas() public {
        bytes32 id = _paid();
        uint256 before = token.balanceOf(payer);
        address relayer = makeAddr("relayer");
        vm.prank(relayer);
        cp.recallWithSig(id, block.timestamp + 300, _recallSig(payerPk, id, block.timestamp + 300));
        assertEq(token.balanceOf(payer), before + AMT);
        assertEq(token.balanceOf(relayer), 0);
        (,,,, ConfirmPay.Status st,,,) = cp.invoices(id);
        assertEq(uint8(st), uint8(ConfirmPay.Status.Recalled));
    }

    function test_recallWithSig_wrongSignerRejected() public {
        bytes32 id = _paid();
        bytes memory sig = _recallSig(0xBAD, id, block.timestamp + 300);
        vm.expectRevert(ConfirmPay.BadSignature.selector);
        cp.recallWithSig(id, block.timestamp + 300, sig);
    }

    function test_recallWithSig_cannotBeRedirectedToOtherInvoice() public {
        bytes32 id = _paid();
        bytes memory sig = _recallSig(payerPk, keccak256("other"), block.timestamp + 300);
        vm.expectRevert(ConfirmPay.BadSignature.selector);
        cp.recallWithSig(id, block.timestamp + 300, sig);
    }

    function test_recallWithSig_expiredAndAfterHold() public {
        bytes32 id = _paid();
        uint256 dl = block.timestamp + 60;
        bytes memory sig = _recallSig(payerPk, id, dl);
        vm.warp(dl + 1);
        vm.expectRevert(ConfirmPay.SignatureExpired.selector);
        cp.recallWithSig(id, dl, sig);
        uint256 dl2 = block.timestamp + 1 days;
        bytes memory sig2 = _recallSig(payerPk, id, dl2);
        vm.warp(block.timestamp + HOLD);
        vm.expectRevert(ConfirmPay.HoldOver.selector);
        cp.recallWithSig(id, dl2, sig2);
    }

    function test_recallWithSig_noReplay() public {
        bytes32 id = _paid();
        uint256 dl = block.timestamp + 300;
        bytes memory sig = _recallSig(payerPk, id, dl);
        cp.recallWithSig(id, dl, sig);
        vm.expectRevert(ConfirmPay.WrongStatus.selector);
        cp.recallWithSig(id, dl, sig);
    }

    function test_recallWithSig_unpaidInvoiceRejected() public {
        bytes32 id = _invoice();
        bytes memory sig = _recallSig(payerPk, id, block.timestamp + 300);
        vm.expectRevert(ConfirmPay.BadSignature.selector);
        cp.recallWithSig(id, block.timestamp + 300, sig);
    }

    // ---------------------------------------------------------------- ERC-8004
    function test_8004_registerSetsAgentWallet() public {
        vm.prank(vendor);
        uint256 agentId = ids.register("data:application/json,{}");
        assertEq(ids.ownerOf(agentId), vendor);
        assertEq(ids.getAgentWallet(agentId), vendor);
        assertEq(ids.tokenURI(agentId), "data:application/json,{}");
    }

    function test_8004_linkIdentity_andLiveValidity() public {
        vm.prank(vendor);
        uint256 agentId = ids.register("ipfs://acme");
        vm.prank(vendor);
        reg.linkIdentity(address(ids), agentId);
        (address r, uint256 a, bool valid) = reg.identityOf(vendor);
        assertEq(r, address(ids)); assertEq(a, agentId); assertTrue(valid);
        // Transfer the identity away: agentWallet is cleared, link shows invalid immediately.
        vm.prank(vendor);
        ids.transferFrom(vendor, scammer, agentId);
        (,, valid) = reg.identityOf(vendor);
        assertFalse(valid);
    }

    function test_8004_cannotLinkSomeoneElsesIdentity() public {
        vm.prank(vendor);
        uint256 agentId = ids.register("ipfs://acme");
        vm.prank(scammer);
        reg.register("Scam Shop", 0);
        vm.prank(scammer);
        vm.expectRevert(PayeeRegistry.IdentityMismatch.selector);
        reg.linkIdentity(address(ids), agentId);
    }

    function test_8004_unregisteredCannotLink() public {
        vm.prank(scammer);
        uint256 agentId = ids.register("ipfs://x");
        vm.prank(scammer);
        vm.expectRevert(PayeeRegistry.NotRegistered.selector);
        reg.linkIdentity(address(ids), agentId);
    }

    function test_8004_reservedKeyAndWalletProof() public {
        vm.prank(vendor);
        uint256 agentId = ids.register("ipfs://acme");
        vm.prank(vendor);
        vm.expectRevert(IdentityRegistry8004.ReservedKey.selector);
        ids.setMetadata(agentId, "agentWallet", abi.encodePacked(scammer));
        // Move agentWallet to vendor2 with vendor2's EIP-712 proof.
        uint256 dl = block.timestamp + 60;
        bytes32 structHash = keccak256(abi.encode(
            keccak256("AgentWalletSet(uint256 agentId,address newWallet,address owner,uint256 deadline)"), agentId, vendor2, vendor, dl));
        bytes32 dom = keccak256(abi.encode(
            keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("ERC8004IdentityRegistry"), keccak256("1"), block.chainid, address(ids)));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(vendorPk, MessageHashUtils.toTypedDataHash(dom, structHash));
        vm.prank(vendor);
        ids.setAgentWallet(agentId, vendor2, dl, abi.encodePacked(r, s, v));
        assertEq(ids.getAgentWallet(agentId), vendor2);
        // A forged proof (signed by someone else) fails.
        (v, r, s) = vm.sign(0xBAD, MessageHashUtils.toTypedDataHash(dom, structHash));
        vm.prank(vendor);
        vm.expectRevert(IdentityRegistry8004.BadSignature.selector);
        ids.setAgentWallet(agentId, vendor2, dl, abi.encodePacked(r, s, v));
    }
}
