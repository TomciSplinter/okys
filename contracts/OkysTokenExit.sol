// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable2Step, Ownable} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IElysiumBridgeFactory, IGatewayRouter} from "./interfaces/IElysiumTokenBridge.sol";

/// @title OkysTokenExit
/// @notice Deployed on Elysium. Fast exits for tokens launched on Elysium.
///         The token is sent through Elysium's mirror bridge to an address on HyperEVM
///         that is unique to this exit and that only the OkysTokenPool can empty.
/// @dev The mirror bridge cannot carry a message, so the exit's details are committed
///      in the destination address instead: receiver = CREATE2(pool, exitKey).
///      Fee-on-transfer and rebasing tokens are rejected, as they are by the bridge.
contract OkysTokenExit is Ownable2Step, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 public constant BPS = 10_000;
    /// @notice Hard ceiling on the fee the owner can ever set (5%).
    uint256 public constant MAX_FEE_BPS = 500;

    /// @notice OkysTokenPool on HyperEVM.
    address public immutable pool;
    /// @notice keccak256 of OkysReceiver's creation code, as reported by the pool.
    bytes32 public immutable receiverInitCodeHash;
    IElysiumBridgeFactory public immutable bridgeFactory;
    IGatewayRouter public immutable router;

    uint256 public feeBps;
    uint256 public nextId;

    event ExitRequested(
        uint256 indexed id,
        address indexed token,
        address indexed recipient,
        address mirror,
        address sender,
        uint256 amount,
        uint256 payout
    );
    event FeeUpdated(uint256 feeBps);

    error ZeroAddress();
    error ZeroAmount();
    error FeeTooHigh();
    error PayoutBelowMinimum();
    error TokenNotBridgeable();
    error UnsupportedToken();
    error BridgeDidNotTakeTokens();

    constructor(
        address owner_,
        address pool_,
        bytes32 receiverInitCodeHash_,
        address bridgeFactory_,
        address router_,
        uint256 feeBps_
    ) Ownable(owner_) {
        if (pool_ == address(0) || bridgeFactory_ == address(0) || router_ == address(0)) revert ZeroAddress();
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        pool = pool_;
        receiverInitCodeHash = receiverInitCodeHash_;
        bridgeFactory = IElysiumBridgeFactory(bridgeFactory_);
        router = IGatewayRouter(router_);
        feeBps = feeBps_;
    }

    function quote(uint256 amount) public view returns (uint256 payout) {
        payout = amount - (amount * feeBps) / BPS;
    }

    /// @notice Same key the pool uses. `mirror` is the token's address on HyperEVM.
    function exitKey(uint256 id, address mirror, address recipient, uint256 amount, uint256 payout)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(id, mirror, recipient, amount, payout));
    }

    /// @notice The HyperEVM address the bridge will deliver this exit's tokens to.
    function receiverFor(bytes32 key) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), pool, key, receiverInitCodeHash)))));
    }

    /// @notice Start a fast exit of `amount` of an Elysium-native `token`.
    ///         Approve this contract for `amount` first.
    function requestExit(address token, uint256 amount, address recipient, uint256 minPayout)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 id)
    {
        if (recipient == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();

        address wallet = bridgeFactory.l2WalletFor(token);
        address mirror = bridgeFactory.expectedL1Mirror(token);
        if (wallet == address(0) || mirror == address(0)) revert TokenNotBridgeable();

        uint256 payout = quote(amount);
        if (payout == 0 || payout < minPayout) revert PayoutBelowMinimum();

        IERC20 t = IERC20(token);
        uint256 before = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), amount);
        if (t.balanceOf(address(this)) - before != amount) revert UnsupportedToken();

        id = nextId++;
        address receiver = receiverFor(exitKey(id, mirror, recipient, amount, payout));

        t.forceApprove(wallet, amount);
        router.outboundTransfer(mirror, receiver, amount, 0, 0, "");
        t.forceApprove(wallet, 0);
        // The bridge must have locked exactly what we pulled, or this exit is not backed.
        if (t.balanceOf(address(this)) != before) revert BridgeDidNotTakeTokens();

        emit ExitRequested(id, token, recipient, mirror, msg.sender, amount, payout);
    }

    function setFee(uint256 feeBps_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = feeBps_;
        emit FeeUpdated(feeBps_);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }
}
