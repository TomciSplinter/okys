// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IOkysPool {
    /// @notice Called by the rollup Bridge when an exit's canonical withdrawal is executed.
    function finalizeExit(uint256 id, address recipient, uint256 amount, uint256 payout) external payable;
}
