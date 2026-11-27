// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Signatures match Elysium's own guide "Bridging Elysium tokens to HyperEVM"
///      (read 2026-11-27). Not yet exercised against the deployed contracts.

/// @notice Elysium's bridge factory (on Elysium).
interface IElysiumBridgeFactory {
    /// @notice The HyperEVM mirror address for an Elysium-native token.
    function expectedL1Mirror(address token) external view returns (address);
    /// @notice The escrow wallet that locks `token` on Elysium. Zero if not set up.
    function l2WalletFor(address token) external view returns (address);
}

/// @notice Elysium's gateway router (on Elysium). Standard Arbitrum signature.
interface IGatewayRouter {
    function outboundTransfer(
        address l1Token,
        address to,
        uint256 amount,
        uint256 maxGas,
        uint256 gasPriceBid,
        bytes calldata data
    ) external payable returns (bytes memory);
}
