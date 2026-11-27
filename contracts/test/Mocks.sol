// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev Test-only stand-ins for the Arbitrum Orbit system contracts. Never deploy.

contract MockArbSys {
    uint256 public count;
    address public lastDestination;
    bytes public lastData;
    uint256 public lastValue;

    function sendTxToL1(address destination, bytes calldata data) external payable returns (uint256) {
        lastDestination = destination;
        lastData = data;
        lastValue = msg.value;
        return count++;
    }
}

contract MockOutbox {
    address public l2ToL1Sender;

    function setSender(address sender) external {
        l2ToL1Sender = sender;
    }
}

contract MockBridge {
    MockOutbox public outbox;

    constructor() {
        outbox = new MockOutbox();
    }

    function activeOutbox() external view returns (address) {
        return address(outbox);
    }

    /// @dev Mimics Outbox.executeTransaction -> Bridge.executeCall.
    function execute(address l2Sender, address to, bytes calldata data) external payable {
        outbox.setSender(l2Sender);
        (bool ok, bytes memory ret) = to.call{value: msg.value}(data);
        outbox.setSender(address(0));
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}

contract RejectingRecipient {
    bool public accept;

    function setAccept(bool accept_) external {
        accept = accept_;
    }

    function claimFrom(address pool) external {
        (bool ok,) = pool.call(abi.encodeWithSignature("claim()"));
        require(ok, "claim failed");
    }

    receive() external payable {
        require(accept, "rejecting");
    }
}

/// @dev Tries to re-enter the pool when it receives a fill.
contract ReentrantRecipient {
    address public pool;
    bool public reentered;

    constructor(address pool_) {
        pool = pool_;
    }

    receive() external payable {
        (bool ok,) = pool.call(abi.encodeWithSignature("withdraw(uint256,address)", 1, address(this)));
        reentered = ok;
    }
}

/// @dev Stand-in for Arbitrum's NodeInterface (0xC8), which reports how many parent-chain
///      confirmations the batch containing a block has.
contract MockNodeInterface {
    uint64 public confirmations;

    function setConfirmations(uint64 confirmations_) external {
        confirmations = confirmations_;
    }

    function getL1Confirmations(bytes32) external view returns (uint64) {
        return confirmations;
    }
}
