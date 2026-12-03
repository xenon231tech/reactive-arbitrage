// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { AbstractReactive } from "@reactive/src/base/AbstractReactive.sol";
import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";

/// @title FlashArb Reactive — cross-chain arbitrage sniper (Lasna testnet).
/// @notice Subscribes to `PriceUpdated(uint256,uint256)` on the ArbPool on
///         Base Sepolia AND on the ArbPool on Unichain Sepolia. It keeps the
///         latest price per chain in its own state. Whenever a new price
///         makes the cross-chain spread reach the threshold (default 2%),
///         it fires ONE reaction that requests TWO callbacks in the same
///         `react()`: BUY on the cheap chain, SELL on the expensive chain.
///         No bot, no keeper, no polling — the reaction is on-chain and
///         event-driven. Speed is the product: Base Sepolia blocks are
///         ~200ms and Unichain Sepolia ~1s, so the full loop (origin event
///         -> react -> callback -> executed swap) is measured in seconds.
/// @dev The pools are labelled test fixtures (fixed owner-set prices, see
///      ArbPool). The Reactive detection, spread math, dual-callback
///      fan-out and authenticated execution are all real.
contract FlashArbReactive is AbstractReactive, Ownable {
    /// @notice PriceUpdated(uint256,uint256) event signature.
    uint256 internal constant PRICE_TOPIC_0 =
        0x945c1c4e99aa89f648fbfe3df471b916f719e16d960fcec0737d4d56bd696838;

    /// @notice Base Sepolia chain id.
    uint256 public constant BASE_CHAIN_ID = 84532;
    /// @notice Unichain Sepolia chain id.
    uint256 public constant UNI_CHAIN_ID = 1301;

    /// @notice Gas limit requested for each destination callback.
    uint64 internal constant CALLBACK_GAS_LIMIT = 1_000_000;

    /// @notice Default spread threshold, basis points (200 = 2%).
    uint256 public constant DEFAULT_THRESHOLD_BPS = 200;
    /// @notice Default trade size in FLASH (100 FLASH per leg).
    uint256 public constant DEFAULT_TRADE_FLASH = 100 ether;

    address public immutable basePool;
    address public immutable uniPool;

    /// @notice Latest seen price per origin chain (mUSD per FLASH, 18 decimals).
    mapping(uint256 => uint256) public priceOf;
    /// @notice Executor contract per destination chain.
    mapping(uint256 => address) public executorOf;

    uint256 public thresholdBps;
    uint256 public tradeFlashAmount;
    uint256 public totalOpportunities;
    uint256 public totalCallbacksRequested;
    uint256 public lastExecutedBasePrice;
    uint256 public lastExecutedUniPrice;
    uint256 public lastExecutedAt;

    event PriceSeen(uint256 indexed chainId, uint256 price, uint256 txHash);
    event ArbOpportunity(
        uint256 indexed cheapChainId,
        uint256 indexed expensiveChainId,
        uint256 cheapPrice,
        uint256 expensivePrice,
        uint256 spreadBps,
        uint256 buyAmountMusd,
        uint256 sellAmountFlash
    );
    event ExecutorSet(uint256 indexed chainId, address indexed executor);
    event ThresholdSet(uint256 thresholdBps);
    event TradeSizeSet(uint256 tradeFlashAmount);

    error ExecutorNotSet(uint256 chainId_);

    constructor(address basePool_, address uniPool_, address owner_) payable Ownable(owner_) {
        basePool = basePool_;
        uniPool = uniPool_;
        thresholdBps = DEFAULT_THRESHOLD_BPS;
        tradeFlashAmount = DEFAULT_TRADE_FLASH;

        SYSTEM.subscribe(BASE_CHAIN_ID, basePool_, PRICE_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(UNI_CHAIN_ID, uniPool_, PRICE_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
    }

    function setExecutor(uint256 chainId_, address executor_) external onlyOwner {
        executorOf[chainId_] = executor_;
        emit ExecutorSet(chainId_, executor_);
    }

    function setThreshold(uint256 thresholdBps_) external onlyOwner {
        require(thresholdBps_ <= 5000, "threshold too high");
        thresholdBps = thresholdBps_;
        emit ThresholdSet(thresholdBps_);
    }

    function setTradeFlashAmount(uint256 tradeFlashAmount_) external onlyOwner {
        tradeFlashAmount = tradeFlashAmount_;
        emit TradeSizeSet(tradeFlashAmount_);
    }

    /// @inheritdoc IReactive
    function react(LogRecord memory log_) external onlySystem {
        // PriceUpdated has NO indexed parameters, so the log carries only
        // topic0 (LOG1) and opCode is 1 — NOT 3. (Lesson learned the hard
        // way on testnet: an opCode == 3 gate silently ignored every
        // PriceUpdated event while still being billed for the react.)
        if (log_.topic0 != PRICE_TOPIC_0 || log_.opCode != 1) return;
        if (log_.chainId != BASE_CHAIN_ID && log_.chainId != UNI_CHAIN_ID) return;

        (uint256 price, ) = abi.decode(log_.data, (uint256, uint256));
        if (price == 0) return;
        priceOf[log_.chainId] = price;
        emit PriceSeen(log_.chainId, price, log_.txHash);

        uint256 basePrice = priceOf[BASE_CHAIN_ID];
        uint256 uniPrice = priceOf[UNI_CHAIN_ID];
        if (basePrice == 0 || uniPrice == 0) return; // need both sides before judging a spread

        uint256 low = basePrice < uniPrice ? basePrice : uniPrice;
        uint256 high = basePrice < uniPrice ? uniPrice : basePrice;
        uint256 cheapChain = basePrice < uniPrice ? BASE_CHAIN_ID : UNI_CHAIN_ID;
        uint256 expensiveChain = basePrice < uniPrice ? UNI_CHAIN_ID : BASE_CHAIN_ID;
        if (low == high) return;

        uint256 spreadBps = ((high - low) * 10000) / low;
        if (spreadBps < thresholdBps) return;

        // Dedupe: the same price pair must not execute twice (the second
        // chain's PriceUpdated for the same pair would otherwise re-fire).
        if (basePrice == lastExecutedBasePrice && uniPrice == lastExecutedUniPrice) return;

        address cheapExecutor = executorOf[cheapChain];
        address expensiveExecutor = executorOf[expensiveChain];
        if (cheapExecutor == address(0)) revert ExecutorNotSet(cheapChain);
        if (expensiveExecutor == address(0)) revert ExecutorNotSet(expensiveChain);

        lastExecutedBasePrice = basePrice;
        lastExecutedUniPrice = uniPrice;
        lastExecutedAt = block.timestamp;
        totalOpportunities += 1;

        // Symmetric sizing: the buy leg spends exactly enough mUSD to
        // receive `tradeFlashAmount` FLASH; the sell leg spends exactly
        // `tradeFlashAmount` FLASH. FLASH nets to zero across both
        // executors; mUSD nets positive by the spread.
        uint256 buyAmountMusd = (tradeFlashAmount * low) / 1e18;
        uint256 sellMinOutMusd = (tradeFlashAmount * high) / 1e18;

        emit ArbOpportunity(cheapChain, expensiveChain, low, high, spreadBps, buyAmountMusd, tradeFlashAmount);

        bytes memory buyPayload = abi.encodeWithSignature(
            "executeArb(address,uint8,uint256,uint256)", address(0), uint8(0), buyAmountMusd, tradeFlashAmount
        );
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: cheapChain,
                recipient: cheapExecutor,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: buyPayload
            })
        );

        bytes memory sellPayload = abi.encodeWithSignature(
            "executeArb(address,uint8,uint256,uint256)", address(0), uint8(1), tradeFlashAmount, sellMinOutMusd
        );
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: expensiveChain,
                recipient: expensiveExecutor,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: sellPayload
            })
        );
        totalCallbacksRequested += 2;
    }

    /// @notice Settle outstanding reactive debt from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }
}
