// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IBridge, IOutbox} from "./interfaces/IArbitrum.sol";
import {IOkysPool} from "./interfaces/IOkysPool.sol";

/// @title OkysPool
/// @notice Deployed on HyperEVM. Holds LP-supplied HYPE, pays exiting users immediately
///         (`fill`) and is repaid, with the fee, when the canonical Elysium withdrawal
///         is executed by the rollup Bridge (`finalizeExit`).
///
/// @dev TRUST MODEL. Read before deploying.
///      `fill` pays out before the withdrawal is proven on HyperEVM, so it cannot be
///      verified on-chain. The `filler` role is trusted to fill only exits that really
///      happened on Elysium and that will survive the challenge period. A compromised or
///      careless filler can lose up to `maxOutstanding` of LP funds, and no more.
///      Everything else is trustless: `finalizeExit` only accepts calls that come from
///      the rollup Bridge and originate from the OkysExit contract on Elysium.
contract OkysPool is IOkysPool, ERC20, Ownable2Step, Pausable, ReentrancyGuard {
    enum Status {
        None,
        Filled,
        Finalized,
        WrittenOff
    }

    uint256 public constant BPS = 10_000;
    /// @notice Hard ceiling on the share of fees the protocol can take (50%).
    uint256 public constant MAX_PROTOCOL_FEE_BPS = 5_000;
    /// @dev Virtual shares. Makes first-depositor share-price manipulation unprofitable.
    uint256 private constant SHARE_OFFSET = 1_000;

    /// @notice Elysium's rollup Bridge on HyperEVM.
    IBridge public immutable bridge;

    /// @notice OkysExit on Elysium. Set once after both contracts are deployed.
    address public exitContract;
    address public filler;
    address public treasury;

    uint256 public protocolFeeBps;
    /// @notice Most HYPE that may be fronted and unrepaid at any time. The LP loss cap.
    uint256 public maxOutstanding;

    /// @notice HYPE fronted to users and awaiting repayment from the bridge.
    uint256 public outstanding;
    /// @notice Protocol's share of fees, held here until collected.
    uint256 public protocolFees;
    /// @notice HYPE owed to recipients whose slow-path delivery failed.
    uint256 public totalClaimable;

    mapping(bytes32 => Status) public status;
    mapping(address => uint256) public claimable;

    event Deposited(address indexed sender, address indexed receiver, uint256 assets, uint256 shares);
    event Withdrawn(address indexed owner, address indexed receiver, uint256 assets, uint256 shares);
    event Filled(uint256 indexed id, address indexed recipient, uint256 amount, uint256 payout);
    event Finalized(uint256 indexed id, address indexed recipient, uint256 amount, uint256 lpFee, uint256 protocolFee);
    event SlowPathDelivered(uint256 indexed id, address indexed recipient, uint256 amount, bool sent);
    event WrittenOff(uint256 indexed id, address indexed recipient, uint256 payout);
    event Recovered(uint256 indexed id, uint256 amount);
    event Claimed(address indexed recipient, uint256 amount);
    event ExitContractSet(address exitContract);
    event FillerSet(address filler);
    event TreasurySet(address treasury);
    event ProtocolFeeSet(uint256 protocolFeeBps);
    event MaxOutstandingSet(uint256 maxOutstanding);
    event ProtocolFeesCollected(address indexed treasury, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error AlreadySet();
    error NotFiller();
    error NotBridge();
    error NotExitContract();
    error BadPayout();
    error BadValue();
    error WrongStatus();
    error OutstandingCapExceeded();
    error InsufficientLiquidity();
    error FeeTooHigh();
    error TransferFailed();

    constructor(address owner_, address bridge_, address filler_, address treasury_, uint256 protocolFeeBps_, uint256 maxOutstanding_)
        ERC20("Okys HYPE LP", "okHYPE")
        Ownable(owner_)
    {
        if (bridge_ == address(0) || filler_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (protocolFeeBps_ > MAX_PROTOCOL_FEE_BPS) revert FeeTooHigh();
        bridge = IBridge(bridge_);
        filler = filler_;
        treasury = treasury_;
        protocolFeeBps = protocolFeeBps_;
        maxOutstanding = maxOutstanding_;
    }

    // ------------------------------------------------------------------ views

    function exitKey(uint256 id, address recipient, uint256 amount, uint256 payout) public pure returns (bytes32) {
        return keccak256(abi.encode(id, recipient, amount, payout));
    }

    /// @notice HYPE in the pool that belongs to LPs and is not lent out.
    function idle() public view returns (uint256) {
        return address(this).balance - protocolFees - totalClaimable;
    }

    /// @notice Total HYPE owned by LPs. Fronted exits count at what was paid out; the
    ///         fee is only recognised when the bridge repays.
    function totalAssets() public view returns (uint256) {
        return idle() + outstanding;
    }

    function convertToShares(uint256 assets) public view returns (uint256) {
        return (assets * (totalSupply() + SHARE_OFFSET)) / (totalAssets() + 1);
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return (shares * (totalAssets() + 1)) / (totalSupply() + SHARE_OFFSET);
    }

    // -------------------------------------------------------------------- LPs

    /// @notice Deposit msg.value HYPE and receive LP shares.
    function deposit(address receiver) external payable nonReentrant whenNotPaused returns (uint256 shares) {
        if (receiver == address(0)) revert ZeroAddress();
        if (msg.value == 0) revert ZeroAmount();
        // msg.value is already in the balance; price shares on the pool as it was before.
        uint256 assetsBefore = totalAssets() - msg.value;
        shares = (msg.value * (totalSupply() + SHARE_OFFSET)) / (assetsBefore + 1);
        if (shares == 0) revert ZeroAmount();
        _mint(receiver, shares);
        emit Deposited(msg.sender, receiver, msg.value, shares);
    }

    /// @notice Burn LP shares for HYPE. Reverts if too much of the pool is lent out;
    ///         try a smaller amount or wait for exits to finalize. Never pausable.
    function withdraw(uint256 shares, address receiver) external nonReentrant returns (uint256 assets) {
        if (receiver == address(0)) revert ZeroAddress();
        if (shares == 0) revert ZeroAmount();
        assets = convertToAssets(shares);
        if (assets == 0) revert ZeroAmount();
        if (assets > idle()) revert InsufficientLiquidity();
        _burn(msg.sender, shares);
        _send(receiver, assets);
        emit Withdrawn(msg.sender, receiver, assets, shares);
    }

    // ------------------------------------------------------------------ exits

    /// @notice Pay an exiting user now. The arguments must match the ExitRequested
    ///         event on Elysium exactly, or the bridge repayment will not match this fill.
    function fill(uint256 id, address recipient, uint256 amount, uint256 payout) external nonReentrant whenNotPaused {
        if (msg.sender != filler) revert NotFiller();
        if (recipient == address(0)) revert ZeroAddress();
        if (payout == 0 || payout > amount) revert BadPayout();

        bytes32 key = exitKey(id, recipient, amount, payout);
        if (status[key] != Status.None) revert WrongStatus();
        if (outstanding + payout > maxOutstanding) revert OutstandingCapExceeded();
        if (payout > idle()) revert InsufficientLiquidity();

        status[key] = Status.Filled;
        outstanding += payout;
        _send(recipient, payout);
        emit Filled(id, recipient, amount, payout);
    }

    /// @inheritdoc IOkysPool
    /// @dev Reached only through Outbox.executeTransaction on HyperEVM after the
    ///      challenge period. Not pausable: repayments must always be accepted.
    function finalizeExit(uint256 id, address recipient, uint256 amount, uint256 payout)
        external
        payable
        nonReentrant
    {
        if (msg.sender != address(bridge)) revert NotBridge();
        if (IOutbox(bridge.activeOutbox()).l2ToL1Sender() != exitContract) revert NotExitContract();
        if (msg.value != amount) revert BadValue();

        bytes32 key = exitKey(id, recipient, amount, payout);
        Status s = status[key];

        if (s == Status.Filled) {
            // Normal case: the pool fronted `payout` and now receives `amount`.
            status[key] = Status.Finalized;
            outstanding -= payout;
            uint256 fee = amount - payout;
            uint256 protocolFee = (fee * protocolFeeBps) / BPS;
            protocolFees += protocolFee;
            emit Finalized(id, recipient, amount, fee - protocolFee, protocolFee);
        } else if (s == Status.None) {
            // Nobody filled. No service was provided, so the user gets the full amount.
            status[key] = Status.Finalized;
            (bool ok,) = recipient.call{value: amount}("");
            if (!ok) {
                claimable[recipient] += amount;
                totalClaimable += amount;
            }
            emit SlowPathDelivered(id, recipient, amount, ok);
        } else if (s == Status.WrittenOff) {
            // A fill that was written off as a loss was repaid after all.
            status[key] = Status.Finalized;
            emit Recovered(id, amount);
        } else {
            revert WrongStatus();
        }
    }

    /// @notice Withdraw HYPE credited to you after a failed slow-path delivery.
    function claim() external nonReentrant {
        uint256 amount = claimable[msg.sender];
        if (amount == 0) revert ZeroAmount();
        claimable[msg.sender] = 0;
        totalClaimable -= amount;
        _send(msg.sender, amount);
        emit Claimed(msg.sender, amount);
    }

    // ------------------------------------------------------------------ admin

    /// @notice One-time link to the OkysExit contract on Elysium.
    function setExitContract(address exitContract_) external onlyOwner {
        if (exitContract != address(0)) revert AlreadySet();
        if (exitContract_ == address(0)) revert ZeroAddress();
        exitContract = exitContract_;
        emit ExitContractSet(exitContract_);
    }

    /// @notice Recognise a fill that will never be repaid as an LP loss. This frees
    ///         the outstanding cap and lowers the share price by `payout`.
    function writeOff(uint256 id, address recipient, uint256 amount, uint256 payout) external onlyOwner {
        bytes32 key = exitKey(id, recipient, amount, payout);
        if (status[key] != Status.Filled) revert WrongStatus();
        status[key] = Status.WrittenOff;
        outstanding -= payout;
        emit WrittenOff(id, recipient, payout);
    }

    function setFiller(address filler_) external onlyOwner {
        if (filler_ == address(0)) revert ZeroAddress();
        filler = filler_;
        emit FillerSet(filler_);
    }

    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function setProtocolFee(uint256 protocolFeeBps_) external onlyOwner {
        if (protocolFeeBps_ > MAX_PROTOCOL_FEE_BPS) revert FeeTooHigh();
        protocolFeeBps = protocolFeeBps_;
        emit ProtocolFeeSet(protocolFeeBps_);
    }

    function setMaxOutstanding(uint256 maxOutstanding_) external onlyOwner {
        maxOutstanding = maxOutstanding_;
        emit MaxOutstandingSet(maxOutstanding_);
    }

    /// @notice Send accrued protocol fees to the treasury. Callable by anyone.
    function collectProtocolFees() external nonReentrant {
        uint256 amount = protocolFees;
        if (amount == 0) revert ZeroAmount();
        protocolFees = 0;
        _send(treasury, amount);
        emit ProtocolFeesCollected(treasury, amount);
    }

    /// @notice Stops new deposits and fills. Withdrawals, repayments and claims keep working.
    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
