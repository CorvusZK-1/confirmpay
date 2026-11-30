// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PayeeRegistry} from "../src/PayeeRegistry.sol";
import {ConfirmPay} from "../src/ConfirmPay.sol";
import {IERC20Auth} from "../src/IERC3009.sol";
import {MockUSD8} from "./mocks/MockUSD8.sol";

contract ConfirmPayTest is Test {
    MockUSD8 token;
    PayeeRegistry reg;
    ConfirmPay cp;
    address vendor = makeAddr("vendor");
    address scammer = makeAddr("scammer");
    uint256 payerPk = 0xA11CE;
    address payer;
    uint64 constant HOLD = 10 minutes;
    bytes32 constant SALT = keccak256("inv-1");
    uint128 constant AMT = 150e6;
    bytes32 KEY;
    bytes32 KEY_CO;
    bytes32 KEY_SHORT;

    function setUp() public virtual {
        token = new MockUSD8();
        reg = new PayeeRegistry();
        cp = new ConfirmPay(IERC20Auth(address(token)), reg, HOLD);
        payer = vm.addr(payerPk);
        KEY = reg.nameKey("Acme Roofing");
        KEY_CO = reg.nameKey("Acme Roofing Co");
        KEY_SHORT = reg.nameKey("Acme Roofin");
        token.mint(payer, 1000e6);
        vm.prank(vendor);
        reg.register("Acme Roofing", bytes32(uint256(0xbeef)));
        vm.prank(payer);
        token.approve(address(cp), type(uint256).max);
    }

    function _invoice() internal returns (bytes32 id) {
        vm.prank(vendor);
        id = cp.createInvoice(SALT, address(0), AMT, uint64(block.timestamp + 1 days), keccak256("memo"));
    }

    // ---- registry
    function test_registry_basics() public view {
        assertTrue(reg.confirm(vendor, "acme roofing")); // case-insensitive
        assertFalse(reg.confirm(scammer, "Acme Roofing"));
        (address w, bool a) = reg.resolve("ACME ROOFING");
        assertEq(w, vendor); assertTrue(a);
    }

    function test_registry_nameTakenAndInvalid() public {
        vm.prank(scammer); vm.expectRevert(PayeeRegistry.NameTaken.selector);
        reg.register("ACME roofing", 0);
        vm.prank(scammer); vm.expectRevert(PayeeRegistry.InvalidName.selector);
        reg.register(unicode"Acmе Roofing", 0); // Cyrillic е
        vm.prank(scammer); vm.expectRevert(PayeeRegistry.InvalidName.selector);
        reg.register(" Acme", 0);
        vm.prank(scammer); vm.expectRevert(PayeeRegistry.InvalidName.selector);
        reg.register("ab", 0);
        vm.prank(vendor); vm.expectRevert(PayeeRegistry.AlreadyRegistered.selector);
        reg.register("Other Name", 0);
    }

    function test_registry_deactivateKeepsNameReserved() public {
        vm.prank(vendor); reg.deactivate();
        assertFalse(reg.confirm(vendor, "Acme Roofing"));
        vm.prank(scammer); vm.expectRevert(PayeeRegistry.NameTaken.selector);
        reg.register("Acme Roofing", 0);
    }

    // ---- invoices
    function test_onlyRegisteredCanInvoice() public {
        vm.prank(scammer); vm.expectRevert(ConfirmPay.NotPayee.selector);
        cp.createInvoice(SALT, address(0), AMT, uint64(block.timestamp + 1 days), 0);
    }

    function test_happyPath_hold_then_release() public {
        bytes32 id = _invoice();
        vm.prank(payer); cp.pay(id, KEY);
        assertEq(token.balanceOf(address(cp)), AMT);
        vm.expectRevert(ConfirmPay.HoldActive.selector);
        cp.release(id);
        skip(HOLD);
        cp.release(id);
        assertEq(token.balanceOf(vendor), AMT);
        assertEq(token.balanceOf(address(cp)), 0);
        (,,,, ConfirmPay.Status st,,,) = cp.invoices(id);
        assertEq(uint8(st), uint8(ConfirmPay.Status.Released));
    }

    function test_nameMismatchRefused() public {
        bytes32 id = _invoice();
        vm.prank(payer); vm.expectRevert(ConfirmPay.NameMismatch.selector);
        cp.pay(id, KEY_CO);
        assertEq(token.balanceOf(payer), 1000e6);
    }

    function test_scammerCannotInvoiceUnderVendorName() public {
        // scammer registers a different name; payer expecting "Acme Roofing" is refused
        vm.prank(scammer); reg.register("Acme Rooflng", 0);
        vm.prank(scammer);
        bytes32 id = cp.createInvoice(SALT, address(0), AMT, uint64(block.timestamp + 1 days), 0);
        vm.prank(payer); vm.expectRevert(ConfirmPay.NameMismatch.selector);
        cp.pay(id, KEY);
    }

    function test_deactivatedPayeeRefused() public {
        bytes32 id = _invoice();
        vm.prank(vendor); reg.deactivate();
        vm.prank(payer); vm.expectRevert(ConfirmPay.NameMismatch.selector);
        cp.pay(id, KEY);
    }

    function test_recallDuringHold() public {
        bytes32 id = _invoice();
        vm.prank(payer); cp.pay(id, KEY);
        vm.prank(vendor); vm.expectRevert(ConfirmPay.NotPaidBy.selector);
        cp.recall(id);
        skip(HOLD - 1);
        vm.prank(payer); cp.recall(id);
        assertEq(token.balanceOf(payer), 1000e6);
        vm.expectRevert(ConfirmPay.WrongStatus.selector);
        cp.release(id);
    }

    function test_recallAfterHoldRefused() public {
        bytes32 id = _invoice();
        vm.prank(payer); cp.pay(id, KEY);
        skip(HOLD);
        vm.prank(payer); vm.expectRevert(ConfirmPay.HoldOver.selector);
        cp.recall(id);
    }

    function test_payTwiceAndAfterReleaseRefused() public {
        bytes32 id = _invoice();
        vm.prank(payer); cp.pay(id, KEY);
        vm.prank(payer); vm.expectRevert(ConfirmPay.WrongStatus.selector);
        cp.pay(id, KEY);
        skip(HOLD); cp.release(id);
        vm.expectRevert(ConfirmPay.WrongStatus.selector);
        cp.release(id);
    }

    function test_vendorRejectRefunds() public {
        bytes32 id = _invoice();
        vm.prank(payer); cp.pay(id, KEY);
        vm.prank(vendor); cp.reject(id);
        assertEq(token.balanceOf(payer), 1000e6);
    }

    function test_intendedPayerOnlyAndExpiry() public {
        vm.prank(vendor);
        bytes32 id = cp.createInvoice(keccak256("x"), makeAddr("someoneElse"), AMT, uint64(block.timestamp + 1 days), 0);
        vm.prank(payer); vm.expectRevert(ConfirmPay.NotAuthorizedPayer.selector);
        cp.pay(id, KEY);
        bytes32 id2 = _invoice();
        skip(2 days);
        vm.prank(payer); vm.expectRevert(ConfirmPay.Expired.selector);
        cp.pay(id2, KEY);
    }

    function test_cancelInvoice() public {
        bytes32 id = _invoice();
        vm.prank(vendor); cp.cancelInvoice(id);
        vm.prank(payer); vm.expectRevert(ConfirmPay.WrongStatus.selector);
        cp.pay(id, KEY);
    }

    function test_invoiceIdsBoundToPayee() public {
        bytes32 id = _invoice();
        vm.prank(scammer); reg.register("Other Co", 0);
        vm.prank(scammer);
        bytes32 id2 = cp.createInvoice(SALT, address(0), AMT, uint64(block.timestamp + 1 days), 0);
        assertTrue(id != id2);
        vm.prank(vendor); vm.expectRevert(ConfirmPay.Exists.selector);
        cp.createInvoice(SALT, address(0), AMT, uint64(block.timestamp + 1 days), 0);
    }

    // ---- gasless
    function _sign(bytes32 id, uint256 value, uint256 pk, address from)
        internal view returns (ConfirmPay.Auth memory a)
    {
        a.from = from; a.validAfter = 0; a.validBefore = block.timestamp + 1 hours;
        bytes32 nonce = cp.authorizationNonce(id);
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(),
            keccak256(abi.encode(token.RECEIVE_TYPEHASH(), from, address(cp), value, a.validAfter, a.validBefore, nonce))));
        (a.v, a.r, a.s) = vm.sign(pk, d);
    }

    function test_gaslessPay() public {
        bytes32 id = _invoice();
        ConfirmPay.Auth memory a = _sign(id, AMT, payerPk, payer);
        address relayer = makeAddr("relayer");
        vm.prank(relayer);
        cp.payWithAuthorization(id, KEY, a);
        (,,,, ConfirmPay.Status st,, address paidBy,) = cp.invoices(id);
        assertEq(uint8(st), uint8(ConfirmPay.Status.Held));
        assertEq(paidBy, payer);
        assertEq(token.balanceOf(address(cp)), AMT);
    }

    function test_gaslessCannotBeRedirectedToOtherInvoice() public {
        bytes32 id = _invoice();
        vm.prank(vendor);
        bytes32 id2 = cp.createInvoice(keccak256("inv-2"), address(0), AMT, uint64(block.timestamp + 1 days), 0);
        ConfirmPay.Auth memory a = _sign(id, AMT, payerPk, payer);
        vm.expectRevert(bytes("bad sig"));
        cp.payWithAuthorization(id2, KEY, a);
    }

    function test_gaslessWrongNameFailsBeforeMovingMoney() public {
        bytes32 id = _invoice();
        ConfirmPay.Auth memory a = _sign(id, AMT, payerPk, payer);
        vm.expectRevert(ConfirmPay.NameMismatch.selector);
        cp.payWithAuthorization(id, KEY_SHORT, a);
        assertEq(token.balanceOf(payer), 1000e6);
    }

    // ---- fuzz
    function testFuzz_amountsConserved(uint128 amt, bool doRecall) public {
        amt = uint128(bound(amt, 1, 1000e6));
        vm.prank(vendor);
        bytes32 id = cp.createInvoice(keccak256("f"), address(0), amt, uint64(block.timestamp + 1 days), 0);
        vm.prank(payer); cp.pay(id, KEY);
        if (doRecall) { vm.prank(payer); cp.recall(id); assertEq(token.balanceOf(payer), 1000e6); }
        else { skip(HOLD); cp.release(id); assertEq(token.balanceOf(vendor), amt); }
        assertEq(token.balanceOf(address(cp)), 0);
    }
}
