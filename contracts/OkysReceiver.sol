// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title OkysReceiver
/// @notice One per token exit, at an address derived from the exit's details. The
///         bridge delivers the exit's tokens here; only the pool can collect them.
/// @dev Deployed by OkysTokenPool with CREATE2. No constructor arguments, so the init
///      code hash is a constant that OkysTokenExit can use to predict the address.
contract OkysReceiver {
    using SafeERC20 for IERC20;

    address private immutable pool;

    constructor() {
        pool = msg.sender;
    }

    function sweep(IERC20 token) external {
        require(msg.sender == pool, "not pool");
        uint256 balance = token.balanceOf(address(this));
        if (balance > 0) token.safeTransfer(pool, balance);
    }
}
