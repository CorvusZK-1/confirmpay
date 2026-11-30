// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal token interface for tUSD8 (USDC-style, EIP-3009).
interface IERC20Auth {
    function transfer(address to, uint256 value) external returns (bool);
    function transferFrom(address from, address to, uint256 value) external returns (bool);
    function balanceOf(address a) external view returns (uint256);
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}
