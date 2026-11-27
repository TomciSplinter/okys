// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {OkysReceiver} from "./OkysReceiver.sol";

/// @title OkysTokenPool
/// @notice Deployed on HyperEVM. One contract, a separate pool per mirror token.
///         LPs deposit a mirror token; the filler pays exiting users from it (`fill`);
///         when the bridge delivers the exit's tokens to that exit's receiver address,
///         anyone can `settle` to repay the pool with the fee.
///
/// @dev TRUST MODEL. Same as OkysPool: `fill` cannot be verified on-chain, so the
///      filler is trusted, and its damage is capped per token by `maxOutstanding`.
///      A token is only usable once the owner gives it a cap. `settle` is trustless:
///      it only counts tokens that actually sit at the exit's own receiver address.
///
///      All accounting uses internal counters, never the contract's raw token balance,
///      so tokens sent here by mistake cannot move share prices.
contract OkysTokenPool is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Filled,
        Finalized,
        WrittenOff
    }

    struct TokenState {
        uint256 idle; // LP tokens held here and not lent out
        uint256 outstanding; // fronted to users, awaiting the bridge
        uint256 maxOutstanding; // LP loss cap. Zero means the token is not enabled
        uint256 totalShares;
        uint256 protocolFees;
    }

    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_PROTOCOL_FEE_BPS = 5_000;
    uint256 private constant SHARE_OFFSET = 1_000;

    /// @notice keccak256 of OkysReceiver's creation code. OkysTokenExit needs this.
    bytes32 public constant RECEIVER_INIT_CODE_HASH = keccak256(type(OkysReceiver).creationCode);

    address public filler;
    address public treasury;
    uint256 public protocolFeeBps;

    mapping(address => TokenState) public tokens;
    mapping(address => mapping(address => uint256)) public sharesOf;
    mapping(address => mapping(address => uint256)) public claimable;
    mapping(bytes32 => Status) public status;

    event Deposited(address indexed token, address indexed sender, address indexed receiver, uint256 assets, uint256 shares);
    event Withdrawn(address indexed token, address indexed owner, address indexed receiver, uint256 assets, uint256 shares);
    event Filled(uint256 indexed id, address indexed token, address indexed recipient, uint256 amount, uint256 payout);
    event Settled(uint256 indexed id, address indexed token, address indexed recipient, uint256 amount, uint256 lpFee, uint256 protocolFee);
    event SlowPathDelivered(uint256 indexed id, address indexed token, address indexed recipient, uint256 amount, bool sent);
    event WrittenOff(uint256 indexed id, address indexed token, uint256 payout);
    event Recovered(uint256 indexed id, address indexed token, uint256 amount);
    event LateTokensSwept(uint256 indexed id, address indexed token, uint256 amount);
    event Claimed(address indexed token, address indexed recipient, uint256 amount);
    event FillerSet(address filler);
    event TreasurySet(address treasury);
    event ProtocolFeeSet(uint256 protocolFeeBps);
    event MaxOutstandingSet(address indexed token, uint256 maxOutstanding);
    event ProtocolFeesCollected(address indexed token, uint256 amount);

    error ZeroAddress();
    error ZeroAmount();
    error NotFiller();
    error BadPayout();
    error WrongStatus();
    error TokenNotEnabled();
    error UnsupportedToken();
    error OutstandingCapExceeded();
    error InsufficientLiquidity();
    error InsufficientShares();
    error NotArrived();
    error FeeTooHigh();

    constructor(address owner_, address filler_, address treasury_, uint256 protocolFeeBps_) Ownable(owner_) {
        if (filler_ == address(0) || treasury_ == address(0)) revert ZeroAddress();
        if (protocolFeeBps_ > MAX_PROTOCOL_FEE_BPS) revert FeeTooHigh();
        filler = filler_;
        treasury = treasury_;
        protocolFeeBps = protocolFeeBps_;
    }

    // ------------------------------------------------------------------ views

    function exitKey(uint256 id, address token, address recipient, uint256 amount, uint256 payout)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(id, token, recipient, amount, payout));
    }

    /// @notice Where the bridge delivers the tokens of the exit with this key.
    function receiverFor(bytes32 key) public view returns (address) {
        return address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), key, RECEIVER_INIT_CODE_HASH))))
        );
    }

    function totalAssets(address token) public view returns (uint256) {
        TokenState storage s = tokens[token];
        return s.idle + s.outstanding;
    }

    function convertToAssets(address token, uint256 shares) public view returns (uint256) {
        return (shares * (totalAssets(token) + 1)) / (tokens[token].totalShares + SHARE_OFFSET);
    }

    // -------------------------------------------------------------------- LPs

    function deposit(address token, uint256 amount, address receiver)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 shares)
    {
        if (receiver == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        TokenState storage s = tokens[token];
        if (s.maxOutstanding == 0) revert TokenNotEnabled();

        shares = (amount * (s.totalShares + SHARE_OFFSET)) / (totalAssets(token) + 1);
        if (shares == 0) revert ZeroAmount();

        _pullExact(IERC20(token), msg.sender, amount);
        s.idle += amount;
        s.totalShares += shares;
        sharesOf[token][receiver] += shares;
        emit Deposited(token, msg.sender, receiver, amount, shares);
    }

    /// @notice Never pausable. Reverts if too much of this token's pool is lent out.
    function withdraw(address token, uint256 shares, address receiver) external nonReentrant returns (uint256 assets) {
        if (receiver == address(0)) revert ZeroAddress();
        if (shares == 0) revert ZeroAmount();
        if (shares > sharesOf[token][msg.sender]) revert InsufficientShares();
        TokenState storage s = tokens[token];

        assets = convertToAssets(token, shares);
        if (assets == 0) revert ZeroAmount();
        if (assets > s.idle) revert InsufficientLiquidity();

        sharesOf[token][msg.sender] -= shares;
        s.totalShares -= shares;
        s.idle -= assets;
        IERC20(token).safeTransfer(receiver, assets);
        emit Withdrawn(token, msg.sender, receiver, assets, shares);
    }

    // ------------------------------------------------------------------ exits

    /// @notice Pay an exiting user now. `token` is the mirror token on HyperEVM. The
    ///         arguments must match the ExitRequested event on Elysium exactly.
    function fill(uint256 id, address token, address recipient, uint256 amount, uint256 payout)
        external
        nonReentrant
        whenNotPaused
    {
        if (msg.sender != filler) revert NotFiller();
        if (recipient == address(0)) revert ZeroAddress();
        if (payout == 0 || payout > amount) revert BadPayout();

        bytes32 key = exitKey(id, token, recipient, amount, payout);
        if (status[key] != Status.None) revert WrongStatus();
        TokenState storage s = tokens[token];
        if (s.outstanding + payout > s.maxOutstanding) revert OutstandingCapExceeded();
        if (payout > s.idle) revert InsufficientLiquidity();

        status[key] = Status.Filled;
        s.idle -= payout;
        s.outstanding += payout;
        IERC20(token).safeTransfer(recipient, payout);
        emit Filled(id, token, recipient, amount, payout);
    }

    /// @notice Collect an exit's tokens once the bridge has delivered them to its
    ///         receiver address. Callable by anyone, and not pausable.
    ///         If the exit was filled, the pool is repaid. If not, the user is paid in full.
    function settle(uint256 id, address token, address recipient, uint256 amount, uint256 payout)
        external
        nonReentrant
    {
        bytes32 key = exitKey(id, token, recipient, amount, payout);
        Status st = status[key];
        if (st == Status.Finalized) revert WrongStatus();

        uint256 received = _sweep(key, IERC20(token));
        if (received < amount) revert NotArrived();

        status[key] = Status.Finalized;
        TokenState storage s = tokens[token];
        uint256 extra = received - amount; // anything beyond the exit goes to LPs

        if (st == Status.Filled) {
            uint256 fee = amount - payout;
            uint256 protocolFee = (fee * protocolFeeBps) / BPS;
            s.outstanding -= payout;
            s.protocolFees += protocolFee;
            s.idle += amount - protocolFee + extra;
            emit Settled(id, token, recipient, amount, fee - protocolFee, protocolFee);
        } else if (st == Status.None) {
            // Nobody filled. No service was provided, so the user gets the full amount.
            s.idle += extra;
            bool sent = _trySend(IERC20(token), recipient, amount);
            if (!sent) claimable[token][recipient] += amount;
            emit SlowPathDelivered(id, token, recipient, amount, sent);
        } else {
            // WrittenOff: a fill counted as lost was repaid after all.
            s.idle += received;
            emit Recovered(id, token, received);
        }
    }

    /// @notice Tokens that reach a receiver after its exit was settled go to that token's LPs.
    function sweepLate(uint256 id, address token, address recipient, uint256 amount, uint256 payout)
        external
        nonReentrant
    {
        bytes32 key = exitKey(id, token, recipient, amount, payout);
        if (status[key] != Status.Finalized) revert WrongStatus();
        uint256 received = _sweep(key, IERC20(token));
        if (received == 0) revert ZeroAmount();
        tokens[token].idle += received;
        emit LateTokensSwept(id, token, received);
    }

    /// @notice Withdraw tokens credited to you after a failed slow-path delivery.
    function claim(address token) external nonReentrant {
        uint256 amount = claimable[token][msg.sender];
        if (amount == 0) revert ZeroAmount();
        claimable[token][msg.sender] = 0;
        IERC20(token).safeTransfer(msg.sender, amount);
        emit Claimed(token, msg.sender, amount);
    }

    // ------------------------------------------------------------------ admin

    /// @notice Enable a mirror token and set the most that may be fronted in it.
    ///         Setting zero stops new deposits and fills; existing positions unwind normally.
    function setMaxOutstanding(address token, uint256 maxOutstanding_) external onlyOwner {
        if (token == address(0)) revert ZeroAddress();
        tokens[token].maxOutstanding = maxOutstanding_;
        emit MaxOutstandingSet(token, maxOutstanding_);
    }

    /// @notice Recognise a fill that will never be repaid as an LP loss.
    function writeOff(uint256 id, address token, address recipient, uint256 amount, uint256 payout) external onlyOwner {
        bytes32 key = exitKey(id, token, recipient, amount, payout);
        if (status[key] != Status.Filled) revert WrongStatus();
        status[key] = Status.WrittenOff;
        tokens[token].outstanding -= payout;
        emit WrittenOff(id, token, payout);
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

    function collectProtocolFees(address token) external nonReentrant {
        uint256 amount = tokens[token].protocolFees;
        if (amount == 0) revert ZeroAmount();
        tokens[token].protocolFees = 0;
        IERC20(token).safeTransfer(treasury, amount);
        emit ProtocolFeesCollected(token, amount);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    // --------------------------------------------------------------- internal

    /// @dev Deploys the exit's receiver if needed, empties it, returns what arrived here.
    function _sweep(bytes32 key, IERC20 token) private returns (uint256 received) {
        address receiver = receiverFor(key);
        if (receiver.code.length == 0) new OkysReceiver{salt: key}();
        uint256 before = token.balanceOf(address(this));
        OkysReceiver(receiver).sweep(token);
        received = token.balanceOf(address(this)) - before;
    }

    function _pullExact(IERC20 token, address from, uint256 amount) private {
        uint256 before = token.balanceOf(address(this));
        token.safeTransferFrom(from, address(this), amount);
        if (token.balanceOf(address(this)) - before != amount) revert UnsupportedToken();
    }

    /// @dev Transfer that reports failure instead of reverting (e.g. a blocked recipient).
    function _trySend(IERC20 token, address to, uint256 amount) private returns (bool) {
        (bool ok, bytes memory ret) = address(token).call(abi.encodeCall(IERC20.transfer, (to, amount)));
        return ok && (ret.length == 0 || abi.decode(ret, (bool)));
    }
}
