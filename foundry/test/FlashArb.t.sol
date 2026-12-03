// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";
import { Vm } from "forge-std/Vm.sol";
import { FlashToken } from "../src/FlashToken.sol";
import { ArbPool } from "../src/ArbPool.sol";
import { ArbExecutor } from "../src/ArbExecutor.sol";
import { FlashArbReactive } from "../src/FlashArbReactive.sol";
import { IReactive } from "@reactive/src/interfaces/IReactive.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Minimal stand-in for the Reactive system contract (0x8888...),
///         etched at the SYSTEM address so subscribe/requestCallback calls
///         succeed in tests. Emits an event per callback so tests can count
///         the dual-callback fan-out.
contract MockSystem {
    event CallbackRequested(uint256 indexed chainId, address indexed recipient);

    function subscribe(uint256, address, uint256, uint256, uint256, uint256) external {}

    function unsubscribe(uint256, address, uint256, uint256, uint256, uint256) external {}

    function requestCallback(ISystemContract.CallbackVersion, bytes memory) external {}

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config_) external {
        emit CallbackRequested(config_.chainId, config_.recipient);
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    receive() external payable {}
}

contract FlashArbTest is Test {
    FlashToken flashBase;
    FlashToken musdBase;
    FlashToken flashUni;
    FlashToken musdUni;
    ArbPool poolBase;
    ArbPool poolUni;
    ArbExecutor execBase;
    ArbExecutor execUni;
    FlashArbReactive reactive;

    address owner = address(0xA11CE);
    address proxy = address(0xBEEF); // mock callback proxy (both chains in tests)
    address constant SYSTEM_ADDR = 0x8888888888888888888888888888888888888888;

    uint256 constant PRICE_TOPIC_0 = 0x945c1c4e99aa89f648fbfe3df471b916f719e16d960fcec0737d4d56bd696838;

    function setUp() public {
        MockSystem mock = new MockSystem();
        vm.etch(SYSTEM_ADDR, address(mock).code);

        flashBase = new FlashToken("FlashArb Token", "FLASH");
        musdBase = new FlashToken("Mock USD", "mUSD");
        flashUni = new FlashToken("FlashArb Token", "FLASH");
        musdUni = new FlashToken("Mock USD", "mUSD");

        poolBase = new ArbPool(address(flashBase), address(musdBase), 1 ether, owner);
        poolUni = new ArbPool(address(flashUni), address(musdUni), 1 ether, owner);

        // Seed pools: 10,000 FLASH + 10,000 mUSD each.
        flashBase.transfer(address(poolBase), 10_000 ether);
        musdBase.transfer(address(poolBase), 10_000 ether);
        flashUni.transfer(address(poolUni), 10_000 ether);
        musdUni.transfer(address(poolUni), 10_000 ether);

        reactive = new FlashArbReactive(address(poolBase), address(poolUni), owner);

        execBase = new ArbExecutor(IPayable(payable(proxy)), address(reactive), address(flashBase), address(musdBase), owner);
        execUni = new ArbExecutor(IPayable(payable(proxy)), address(reactive), address(flashUni), address(musdUni), owner);
        vm.prank(owner);
        execBase.setPool(address(poolBase));
        vm.prank(owner);
        execUni.setPool(address(poolUni));

        vm.prank(owner);
        reactive.setExecutor(84532, address(execBase));
        vm.prank(owner);
        reactive.setExecutor(1301, address(execUni));

        // Seed executors: 1,000 FLASH + 1,000 mUSD each.
        flashBase.transfer(address(execBase), 1_000 ether);
        musdBase.transfer(address(execBase), 1_000 ether);
        flashUni.transfer(address(execUni), 1_000 ether);
        musdUni.transfer(address(execUni), 1_000 ether);
    }

    function _priceLog(uint256 chainId, address pool, uint256 price) internal pure returns (IReactive.LogRecord memory) {
        return IReactive.LogRecord({
            chainId: chainId,
            contractAddress: pool,
            topic0: PRICE_TOPIC_0,
            topic1: 0,
            topic2: 0,
            topic3: 0,
            data: abi.encode(price, uint256(1234567890)),
            blockNumber: 1,
            opCode: 1, // PriceUpdated has no indexed params: LOG1, not LOG3
            blockHash: 0,
            txHash: 0x1234,
            logIndex: 0
        });
    }

    function testTokenMint() public view {
        assertEq(flashBase.balanceOf(address(this)), 1_000_000 ether - 11_000 ether);
        assertEq(flashBase.totalSupply(), 1_000_000 ether);
    }

    function testPoolSwapBuyAndSell() public {
        // Buy 100 FLASH at $1.00 with 100 mUSD.
        musdBase.approve(address(poolBase), 100 ether);
        uint256 out = poolBase.swapBuy(100 ether, 100 ether);
        assertEq(out, 100 ether);
        assertEq(flashBase.balanceOf(address(this)), 1_000_000 ether - 11_000 ether + 100 ether);
        // Sell 100 FLASH at $1.05 after a price move.
        vm.prank(owner);
        poolBase.setPrice(105 ether / 100);
        flashBase.approve(address(poolBase), 100 ether);
        uint256 musdOut = poolBase.swapSell(100 ether, 105 ether);
        assertEq(musdOut, 105 ether);
    }

    function testPoolSetPriceRejectsZero() public {
        vm.prank(owner);
        vm.expectRevert(ArbPool.ZeroPrice.selector);
        poolBase.setPrice(0);
    }

    function testExecutorBuyAndSell() public {
        vm.prank(proxy);
        uint256 out = execBase.executeArb(address(reactive), 0, 100 ether, 100 ether);
        assertEq(out, 100 ether);
        assertEq(flashBase.balanceOf(address(execBase)), 1_100 ether);
        assertEq(musdBase.balanceOf(address(execBase)), 900 ether);
        assertEq(execBase.tradesExecuted(), 1);

        vm.prank(proxy);
        uint256 musdOut = execUni.executeArb(address(reactive), 1, 100 ether, 100 ether);
        assertEq(musdOut, 100 ether);
        assertEq(execUni.tradesExecuted(), 1);
    }

    function testExecutorRejectsNonProxy() public {
        vm.expectRevert();
        execBase.executeArb(address(reactive), 0, 100 ether, 100 ether);
    }

    function testExecutorRejectsWrongSender() public {
        vm.prank(proxy);
        vm.expectRevert();
        execBase.executeArb(address(0xDEAD), 0, 100 ether, 100 ether);
    }

    function testReactNoOpportunityBelowThreshold() public {
        // Base $1.00 seen, Uni $1.01 seen: spread 1% < 2% threshold.
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(84532, address(poolBase), 1 ether));
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(1301, address(poolUni), 101 ether / 100));
        assertEq(reactive.totalOpportunities(), 0);
        assertEq(reactive.totalCallbacksRequested(), 0);
    }

    function testReactFiresDualCallbackAtThreshold() public {
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(84532, address(poolBase), 1 ether));
        vm.prank(SYSTEM_ADDR);
        vm.recordLogs();
        reactive.react(_priceLog(1301, address(poolUni), 105 ether / 100)); // 5% spread
        Vm.Log[] memory logs = vm.getRecordedLogs();
        // PriceSeen + ArbOpportunity (RSC) + 2x CallbackRequested (MockSystem)
        assertEq(logs.length, 4);
        assertEq(reactive.totalOpportunities(), 1);
        assertEq(reactive.totalCallbacksRequested(), 2);
        assertEq(reactive.lastExecutedBasePrice(), 1 ether);
        assertEq(reactive.lastExecutedUniPrice(), 105 ether / 100);
    }

    function testReactDedupesSamePricePair() public {
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(84532, address(poolBase), 1 ether));
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(1301, address(poolUni), 105 ether / 100));
        assertEq(reactive.totalOpportunities(), 1);
        // Same pair again (e.g. a re-emitted price) must NOT fire again.
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(84532, address(poolBase), 1 ether));
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(1301, address(poolUni), 105 ether / 100));
        assertEq(reactive.totalOpportunities(), 1);
        assertEq(reactive.totalCallbacksRequested(), 2);
    }

    function testReactReverseDirectionFiresAgain() public {
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(84532, address(poolBase), 1 ether));
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(1301, address(poolUni), 105 ether / 100));
        assertEq(reactive.totalOpportunities(), 1);
        // Now Base jumps to $1.10 (Uni still $1.05): new pair, spread ~4.76%.
        vm.prank(SYSTEM_ADDR);
        reactive.react(_priceLog(84532, address(poolBase), 110 ether / 100));
        assertEq(reactive.totalOpportunities(), 2);
        assertEq(reactive.totalCallbacksRequested(), 4);
    }

    function testReactRejectsNonSystem() public {
        vm.expectRevert();
        reactive.react(_priceLog(84532, address(poolBase), 1 ether));
    }

    function testReactIgnoresWrongOpCode() public {
        // A LOG3-shaped record for the same event must NOT fire: real
        // PriceUpdated logs arrive with opCode 1 (no indexed params).
        IReactive.LogRecord memory log = _priceLog(1301, address(poolUni), 105 ether / 100);
        log.opCode = 3;
        vm.prank(SYSTEM_ADDR);
        reactive.react(log);
        assertEq(reactive.totalOpportunities(), 0);
        assertEq(reactive.priceOf(1301), 0);
    }

    function testFullRoundTripProfitMath() public {
        // Simulate what the two callbacks do after a 5% spread:
        // buy 100 FLASH on Base at $1.00, sell 100 FLASH on Uni at $1.05.
        uint256 musdBefore = musdBase.balanceOf(address(execBase)) + musdUni.balanceOf(address(execUni));
        uint256 flashBefore = flashBase.balanceOf(address(execBase)) + flashUni.balanceOf(address(execUni));
        vm.prank(proxy);
        execBase.executeArb(address(reactive), 0, 100 ether, 100 ether);
        vm.prank(owner);
        poolUni.setPrice(105 ether / 100);
        vm.prank(proxy);
        execUni.executeArb(address(reactive), 1, 100 ether, 105 ether);
        uint256 musdAfter = musdBase.balanceOf(address(execBase)) + musdUni.balanceOf(address(execUni));
        uint256 flashAfter = flashBase.balanceOf(address(execBase)) + flashUni.balanceOf(address(execUni));
        assertEq(flashAfter, flashBefore); // FLASH nets to zero
        assertEq(musdAfter, musdBefore + 5 ether); // +5 mUSD profit on 100 FLASH
    }
}
