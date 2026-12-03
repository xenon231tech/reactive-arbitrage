// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { AbstractCallback } from "@reactive/src/base/AbstractCallback.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

interface IArbPool {
    function swapBuy(uint256 musdIn_, uint256 minFlashOut_) external returns (uint256);
    function swapSell(uint256 flashIn_, uint256 minMusdOut_) external returns (uint256);
    function price() external view returns (uint256);
}

/// @title ArbExecutor — one per destination chain (Base Sepolia + Unichain Sepolia).
/// @notice Holds FLASH + mUSD inventory. Only the authorized FlashArb
///         Reactive contract (via the chain's callback proxy) can call
///         `executeArb`. Direction 0 = BUY (spend mUSD, receive FLASH at the
///         cheap pool), direction 1 = SELL (spend FLASH, receive mUSD at the
///         expensive pool). The two legs together are one arbitrage round:
///         FLASH nets to zero across both executors, mUSD nets positive by
///         the spread.
contract ArbExecutor is AbstractCallback, Ownable {
    using SafeERC20 for IERC20;

    address public immutable flash;
    address public immutable musd;
    address public pool;

    uint256 public tradesExecuted;
    uint256 public totalBoughtFlash;
    uint256 public totalSoldFlash;
    uint256 public totalMusdSpent;
    uint256 public totalMusdReceived;

    event PoolSet(address indexed pool);
    event Executed(
        address indexed reactive,
        uint8 indexed direction,
        uint256 amountIn,
        uint256 amountOut,
        uint256 price,
        uint256 tradesExecuted
    );

    error PoolNotSet();
    error BadDirection(uint8 direction_);

    constructor(IPayable callbackProxy_, address callbackSender_, address flash_, address musd_, address owner_)
        payable
        AbstractCallback(callbackProxy_, callbackSender_)
        Ownable(owner_)
    {
        flash = flash_;
        musd = musd_;
    }

    function setPool(address pool_) external onlyOwner {
        pool = pool_;
        emit PoolSet(pool_);
    }

    /// @notice Execute one arbitrage leg. Called ONLY by the destination
    ///         chain's callback proxy on behalf of the FlashArb RSC. The
    ///         first argument is overwritten by the proxy with the RSC address.
    function executeArb(address reactive_, uint8 direction_, uint256 amountIn_, uint256 minOut_)
        external
        onlyServiceProvider
        onlyCallbackSender(reactive_)
        returns (uint256 amountOut)
    {
        if (pool == address(0)) revert PoolNotSet();
        if (direction_ == 0) {
            IERC20(musd).safeIncreaseAllowance(pool, amountIn_);
            amountOut = IArbPool(pool).swapBuy(amountIn_, minOut_);
            totalBoughtFlash += amountOut;
            totalMusdSpent += amountIn_;
        } else if (direction_ == 1) {
            IERC20(flash).safeIncreaseAllowance(pool, amountIn_);
            amountOut = IArbPool(pool).swapSell(amountIn_, minOut_);
            totalSoldFlash += amountIn_;
            totalMusdReceived += amountOut;
        } else {
            revert BadDirection(direction_);
        }
        tradesExecuted += 1;
        emit Executed(reactive_, direction_, amountIn_, amountOut, IArbPool(pool).price(), tradesExecuted);
    }

    /// @notice Settle outstanding callback-proxy debt from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }

    /// @notice Owner recovery of inventory (testnet demo cleanup only).
    function sweep(address token_, address to_, uint256 amount_) external onlyOwner {
        IERC20(token_).safeTransfer(to_, amount_);
    }
}
