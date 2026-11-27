// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ArbOS precompile at 0x64 on every Arbitrum Orbit chain, including Elysium.
interface IArbSys {
    /// @notice Send a message, with optional native value, to the parent chain (HyperEVM).
    /// @return A unique id for the outgoing message.
    function sendTxToL1(address destination, bytes calldata data) external payable returns (uint256);
}

/// @notice The rollup's Bridge on the parent chain. It is msg.sender for every executed withdrawal.
interface IBridge {
    function activeOutbox() external view returns (address);
}

/// @notice The rollup's Outbox on the parent chain.
interface IOutbox {
    /// @notice The child-chain address that sent the message currently being executed.
    function l2ToL1Sender() external view returns (address);
}
