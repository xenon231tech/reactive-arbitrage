// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

/// @title ArbPool — mock constant-price pool + price feed (TEST FIXTURE).
/// @notice Holds FLASH and mUSD and swaps at a fixed, owner-set price
///         (`price` = mUSD per FLASH, 18 decimals: 1e18 = $1.00).
///         Every price change emits `PriceUpdated`, which the FlashArb
///         Reactive contract on Lasna subscribes to.
/// @dev This is deliberately NOT a real AMM: the price does not move with
///      trades, there are no fees and no slippage curve. That is what makes
///      the demo deterministic — the Reactive detection + callback flow is
///      real, the price source is a labelled test fixture. In production
///      this would be replaced by a real DEX pool (e.g. a Uniswap v2/v4
///      `Sync`/`Swap` event) with the same event shape.
contract ArbPool is Ownable {
    using SafeERC20 for IERC20;

    address public immutable flash;
    address public immutable musd;

    /// @notice mUSD per FLASH, 18 decimals.
    uint256 public price;

    event PriceUpdated(uint256 price, uint256 timestamp);
    event Swap(address indexed trader, bool indexed isBuy, uint256 amountIn, uint256 amountOut, uint256 price);

    error ZeroPrice();
    error InsufficientOutput(uint256 expected_, uint256 available_);

    constructor(address flash_, address musd_, uint256 initialPrice_, address owner_) Ownable(owner_) {
        if (initialPrice_ == 0) revert ZeroPrice();
        flash = flash_;
        musd = musd_;
        price = initialPrice_;
        emit PriceUpdated(initialPrice_, block.timestamp);
    }

    /// @notice Move the pool price (demo trigger). Emits the event Reactive watches.
    function setPrice(uint256 price_) external onlyOwner {
        if (price_ == 0) revert ZeroPrice();
        price = price_;
        emit PriceUpdated(price_, block.timestamp);
    }

    /// @notice Buy FLASH with mUSD at the pool price. `flashOut = musdIn / price`.
    function swapBuy(uint256 musdIn_, uint256 minFlashOut_) external returns (uint256 flashOut) {
        flashOut = (musdIn_ * 1e18) / price;
        if (flashOut < minFlashOut_) revert InsufficientOutput(minFlashOut_, flashOut);
        IERC20(musd).safeTransferFrom(msg.sender, address(this), musdIn_);
        IERC20(flash).safeTransfer(msg.sender, flashOut);
        emit Swap(msg.sender, true, musdIn_, flashOut, price);
    }

    /// @notice Sell FLASH for mUSD at the pool price. `musdOut = flashIn * price`.
    function swapSell(uint256 flashIn_, uint256 minMusdOut_) external returns (uint256 musdOut) {
        musdOut = (flashIn_ * price) / 1e18;
        if (musdOut < minMusdOut_) revert InsufficientOutput(minMusdOut_, musdOut);
        IERC20(flash).safeTransferFrom(msg.sender, address(this), flashIn_);
        IERC20(musd).safeTransfer(msg.sender, musdOut);
        emit Swap(msg.sender, false, flashIn_, musdOut, price);
    }
}
