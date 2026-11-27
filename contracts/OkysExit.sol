// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IArbSys} from "./interfaces/IArbitrum.sol";
import {IOkysPool} from "./interfaces/IOkysPool.sol";

/// @title OkysExit
/// @notice Deployed on Elysium. A user sends HYPE here to leave Elysium. The HYPE is
///         withdrawn through the canonical bridge to the OkysPool on HyperEVM, which pays
///         the user straight away and is repaid when the withdrawal clears.
/// @dev This contract never holds funds: every wei received is forwarded to ArbSys in
///      the same call. If nobody fills the exit, the canonical withdrawal still delivers
///      the full amount to the recipient, so the worst case for a user is the normal wait.
contract OkysExit is Ownable2Step, Pausable {
    IArbSys public constant ARB_SYS = IArbSys(address(100));

    uint256 public constant BPS = 10_000;
    /// @notice Hard ceiling on the fee the owner can ever set (5%).
    uint256 public constant MAX_FEE_BPS = 500;

    /// @notice OkysPool on HyperEVM. Fixed at deployment.
    address public immutable pool;

    uint256 public feeBps;
    uint256 public minAmount;
    uint256 public maxAmount;
    uint256 public nextId;

    event ExitRequested(
        uint256 indexed id,
        address indexed sender,
        address indexed recipient,
        uint256 amount,
        uint256 payout,
        uint256 arbMessageId
    );
    event FeeUpdated(uint256 feeBps);
    event LimitsUpdated(uint256 minAmount, uint256 maxAmount);

    error ZeroAddress();
    error FeeTooHigh();
    error BadLimits();
    error AmountOutOfRange();
    error PayoutBelowMinimum();

    constructor(address owner_, address pool_, uint256 feeBps_, uint256 minAmount_, uint256 maxAmount_)
        Ownable(owner_)
    {
        if (pool_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        if (minAmount_ == 0 || minAmount_ > maxAmount_) revert BadLimits();
        pool = pool_;
        feeBps = feeBps_;
        minAmount = minAmount_;
        maxAmount = maxAmount_;
    }

    /// @notice What `amount` of HYPE pays out on HyperEVM at the current fee.
    function quote(uint256 amount) public view returns (uint256 payout) {
        payout = amount - (amount * feeBps) / BPS;
    }

    /// @notice Start a fast exit of msg.value HYPE.
    /// @param recipient Address that receives HYPE on HyperEVM.
    /// @param minPayout Reverts if the fee changed and the payout would be lower than this.
    function requestExit(address recipient, uint256 minPayout) external payable whenNotPaused returns (uint256 id) {
        if (recipient == address(0)) revert ZeroAddress();
        uint256 amount = msg.value;
        if (amount < minAmount || amount > maxAmount) revert AmountOutOfRange();

        uint256 payout = quote(amount);
        if (payout < minPayout) revert PayoutBelowMinimum();

        id = nextId++;
        bytes memory data = abi.encodeCall(IOkysPool.finalizeExit, (id, recipient, amount, payout));
        uint256 arbMessageId = ARB_SYS.sendTxToL1{value: amount}(pool, data);

        emit ExitRequested(id, msg.sender, recipient, amount, payout, arbMessageId);
    }

    function setFee(uint256 feeBps_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = feeBps_;
        emit FeeUpdated(feeBps_);
    }

    function setLimits(uint256 minAmount_, uint256 maxAmount_) external onlyOwner {
        if (minAmount_ == 0 || minAmount_ > maxAmount_) revert BadLimits();
        minAmount = minAmount_;
        maxAmount = maxAmount_;
        emit LimitsUpdated(minAmount_, maxAmount_);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }
}
