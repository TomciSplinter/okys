// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev Test-only. Never deploy.

contract MockERC20 is ERC20 {
    mapping(address => bool) public blocked;

    constructor(string memory n, string memory s) ERC20(n, s) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function setBlocked(address who, bool b) external {
        blocked[who] = b;
    }

    function _update(address from, address to, uint256 value) internal override {
        require(!blocked[to], "blocked");
        super._update(from, to, value);
    }
}

/// @dev Charges 1% on every transfer.
contract FeeOnTransferToken is ERC20 {
    constructor() ERC20("Fee", "FEE") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0)) {
            uint256 fee = value / 100;
            super._update(from, address(0xdead), fee);
            value -= fee;
        }
        super._update(from, to, value);
    }
}

/// @dev Plays Elysium's bridge factory, gateway router and escrow wallet in one.
contract MockTokenBridge {
    mapping(address => address) public mirrorOf; // elysium token => mirror
    mapping(address => address) public tokenOf; // mirror => elysium token
    bool public takeNothing;

    address public lastMirror;
    address public lastTo;
    uint256 public lastAmount;

    function register(address token, address mirror) external {
        mirrorOf[token] = mirror;
        tokenOf[mirror] = token;
    }

    function setTakeNothing(bool v) external {
        takeNothing = v;
    }

    function expectedL1Mirror(address token) external view returns (address) {
        return mirrorOf[token];
    }

    function l2WalletFor(address token) external view returns (address) {
        return mirrorOf[token] == address(0) ? address(0) : address(this);
    }

    function outboundTransfer(address mirror, address to, uint256 amount, uint256, uint256, bytes calldata)
        external
        payable
        returns (bytes memory)
    {
        require(tokenOf[mirror] != address(0), "not routed");
        if (!takeNothing) IERC20(tokenOf[mirror]).transferFrom(msg.sender, address(this), amount);
        lastMirror = mirror;
        lastTo = to;
        lastAmount = amount;
        return "";
    }
}
