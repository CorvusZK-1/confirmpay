// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {PayeeRegistry} from "../src/PayeeRegistry.sol";
import {ConfirmPay} from "../src/ConfirmPay.sol";
import {IdentityRegistry8004} from "../src/IdentityRegistry8004.sol";
import {IERC20Auth} from "../src/IERC3009.sol";

contract Deploy is Script {
    address constant TUSD8 = 0x456569838f1d43009A91ebA4263147Afd7233483;

    function run() external {
        require(block.chainid == 44005, "Aevum testnet only");
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(pk);
        IdentityRegistry8004 ids = new IdentityRegistry8004();
        PayeeRegistry reg = new PayeeRegistry();
        ConfirmPay cp = new ConfirmPay(IERC20Auth(TUSD8), reg, 10 minutes);
        vm.stopBroadcast();
        console.log("IdentityRegistry8004", address(ids));
        console.log("PayeeRegistry       ", address(reg));
        console.log("ConfirmPay          ", address(cp));
    }
}
