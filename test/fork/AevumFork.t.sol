// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PayeeRegistry} from "../../src/PayeeRegistry.sol";
import {ConfirmPay} from "../../src/ConfirmPay.sol";
import {IERC20Auth} from "../../src/IERC3009.sol";

interface IToken is IERC20Auth {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function decimals() external view returns (uint8);
}

/// Runs against the REAL tUSD8 on a fork of Aevum testnet:
///   forge test --match-path "test/fork/*" --fork-url https://rpc-test.qday.info
/// Skipped automatically when not run on chain 44005.
contract AevumForkTest is Test {
    IToken constant TUSD8 = IToken(0x456569838f1d43009A91ebA4263147Afd7233483);
    bytes32 constant RECEIVE_TYPEHASH = keccak256(
        "ReceiveWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    function test_gasless_hold_release_on_real_tusd8() public {
        if (block.chainid != 44005) return;
        assertEq(TUSD8.decimals(), 6);
        PayeeRegistry reg = new PayeeRegistry();
        ConfirmPay cp = new ConfirmPay(TUSD8, reg, 10 minutes);
        address vendor = makeAddr("vendor");
        uint256 pk = 0xBEEF1;
        address payer = vm.addr(pk);
        deal(address(TUSD8), payer, 100e6);
        vm.prank(vendor);
        reg.register("Acme Roofing", 0);
        bytes32 key = reg.nameKey("Acme Roofing");
        vm.prank(vendor);
        bytes32 id = cp.createInvoice(keccak256("a"), payer, 25e6, uint64(block.timestamp + 1 days), 0);

        ConfirmPay.Auth memory a;
        a.from = payer; a.validBefore = block.timestamp + 1 hours;
        bytes32 nonce = cp.authorizationNonce(id);
        bytes32 d = keccak256(abi.encodePacked("\x19\x01", TUSD8.DOMAIN_SEPARATOR(),
            keccak256(abi.encode(RECEIVE_TYPEHASH, payer, address(cp), uint256(25e6), a.validAfter, a.validBefore, nonce))));
        (a.v, a.r, a.s) = vm.sign(pk, d);
        cp.payWithAuthorization(id, key, a);
        skip(10 minutes);
        cp.release(id);
        assertEq(TUSD8.balanceOf(vendor), 25e6);
    }
}
