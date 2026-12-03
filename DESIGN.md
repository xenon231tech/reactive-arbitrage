# FlashArb — DESIGN

Track 1 "Every Second Counts", Reactive Omni Buildathon (DoraHacks).
Deadline: 6 Dec 2026 03:00 WIB (5 Dec 20:00 UTC). Testnet only.
Hunting wallet only: `0xe28A4a83e2726b35A8e03a7fd2FaC2dA418AFC3E`
(key at `~/.config/wallets/agent-evm-2026-11-12.json`, never printed).

## Idea
A cross-chain arbitrage sniper. The same asset (FLASH) is quoted at
different prices on Base Sepolia and on Unichain Sepolia. A Reactive Smart
Contract on Lasna watches both prices; the moment the spread reaches the
threshold (default 2%), it reacts and fires TWO callbacks in the same
`react()` — BUY on the cheap chain, SELL on the expensive chain. The two
legs together are one arbitrage round: FLASH nets to zero across both
executors, mUSD nets positive by exactly the spread.

Why it fits Track 1: reaction time IS the product. Base Sepolia blocks are
~200ms and Unichain Sepolia ~1s, and the whole loop (origin event -> react
-> callback -> executed swap) is measured in seconds and reported with
real timestamps. A polling keeper would be slower and needs keys online;
here the reaction is on-chain and event-driven.

## Chains / network facts (verified 4 Dec 2026)
- Reactive Lasna testnet: chain id **5318007**, RPC
  `https://lasna-rpc.rnk.dev/`, explorer `https://lasna.reactscan.net/`,
  currency lREACT, base fee 100 gwei. System contract
  `0x8888888888888888888888888888888888888888`.
- Base Sepolia: chain id **84532**, RPC `https://sepolia.base.org`,
  explorer `https://sepolia.basescan.org`. Callback proxy (official docs
  page, crawled 3 Dec 2026): `0x476F44b11F5C942c58f4c8E3d0300E5710743585`
  (code verified on-chain, 438 bytes).
- Unichain Sepolia: chain id **1301**, RPC `https://sepolia.unichain.org`,
  explorer `https://sepolia.uniscan.xyz`. Callback proxy (same official
  page): `0x775c9B990ADe401060B78D0e98684eEf8d2466C1` (code verified
  on-chain, 438 bytes).
- Ethereum Sepolia: chain id **11155111**, callback proxy
  `0xAa14d9Cd0f788Ca23d11805986C1d8bd035D23b4` (as in AutoSplit).
- Track 1 rule (official blog): built on Unichain Sepolia, Base Sepolia,
  or both, with Lasna in the middle. Judging: four criteria scored 1-5
  equally weighted (works / reactive contract really does the work /
  useful / completeness). For Track 1 the submission must include the
  measured full-loop latency and how it was measured.
- Lasna rejects EIP-1559 type-2 txs — use legacy `gasPrice: 100 gwei`.
- Unbounded `eth_getLogs` fromBlock 0 fails on public RPCs — use bounded ranges.
- lREACT faucet: send Sepolia ETH to
  `0x9b9BB25f1A81078C544C829c5EB7822d747Cf434`, 1 ETH -> 100 lREACT.

## Contracts
### 1. `FlashToken.sol` — Base Sepolia + Unichain Sepolia (x2 each)
Generic mintable ERC20. Deployed as FLASH ("FlashArb Token") and mUSD
("Mock USD") on each chain, 1,000,000 minted to the deployer per token.
Testnet play money only.

### 2. `ArbPool.sol` — Base Sepolia + Unichain Sepolia (TEST FIXTURE)
Holds FLASH + mUSD, swaps at a fixed owner-set `price` (mUSD per FLASH,
18 decimals: 1e18 = $1.00). `setPrice` emits `PriceUpdated(price,
timestamp)` — the event the RSC subscribes to. `swapBuy(musdIn,
minFlashOut)`: `flashOut = musdIn / price`. `swapSell(flashIn,
minMusdOut)`: `musdOut = flashIn * price`.
Honest label: this is NOT a real AMM — price does not move with trades,
no fees, no slippage curve. That is what makes the demo deterministic.
The Reactive detection, spread math, dual-callback fan-out and
authenticated execution are all real. In production the pool would be a
real DEX pool (e.g. Uniswap v2/v4 `Sync`/`Swap`) with the same event shape.

### 3. `ArbExecutor.sol` — Base Sepolia + Unichain Sepolia
Inherits `AbstractCallback` (proxy = that chain's callback proxy,
`callbackSender` = RSC address, immutable) + `Ownable`. Holds FLASH +
mUSD inventory. `executeArb(reactive_, direction_, amountIn_,
minOut_)` — `onlyServiceProvider` + `onlyCallbackSender(reactive_)`.
Direction 0 = BUY (spend mUSD, receive FLASH), 1 = SELL (spend FLASH,
receive mUSD). Emits `Executed`. Counters for the frontend
(`tradesExecuted`, `totalBoughtFlash`, `totalSoldFlash`,
`totalMusdSpent`, `totalMusdReceived`). `sweep` = owner recovery of
inventory (demo cleanup only).

### 4. `FlashArbReactive.sol` — Lasna (reactive contract)
Inherits `AbstractReactive` + `Ownable`.
- Constructor `(basePool, uniPool, owner)` subscribes to
  `(84532, basePool, PRICE_TOPIC0, IGNORE, IGNORE, IGNORE)` and
  `(1301, uniPool, PRICE_TOPIC0, IGNORE, IGNORE, IGNORE)`.
  `PRICE_TOPIC0 = keccak256("PriceUpdated(uint256,uint256)") =
  0x945c1c4e99aa89f648fbfe3df471b916f719e16d960fcec0737d4d56bd696838`.
- `priceOf[chainId]` — latest seen price per chain, updated in `react()`.
- `executorOf[chainId]` — set post-deploy by owner via `setExecutor`
  (breaks the deploy cycle: executors need the RSC address first).
- `thresholdBps` (default 200 = 2%), `tradeFlashAmount` (default 100 FLASH).
- `react(LogRecord)`: `onlySystem`. Checks topic0 + opCode 3 + chain is
  84532/1301, decodes `(price, timestamp)`, stores it, emits `PriceSeen`.
  When both prices are known: `spreadBps = (high-low)*10000/low`; if
  `>= threshold` and the pair differs from `lastExecuted(Base,Uni)`
  (dedupe — the second chain's event for the same pair must not re-fire),
  it emits `ArbOpportunity` and requests TWO callbacks in the same
  `react()`: BUY to the cheap chain's executor, SELL to the expensive
  chain's executor, gas limit 1,000,000 each. Symmetric sizing: buy leg
  spends `tradeFlash * low / 1e18` mUSD to receive exactly `tradeFlash`
  FLASH; sell leg spends exactly `tradeFlash` FLASH for
  `tradeFlash * high / 1e18` mUSD. Profit = `tradeFlash * (high-low)`.
  Example: $1.00 vs $1.05 -> buy 100 FLASH for 100 mUSD, sell 100 FLASH
  for 105 mUSD, profit +5 mUSD, FLASH net 0.
- Never reverts as a filter except when an executor is unset (a config
  error the owner must fix before arming).

## Deploy order
1. Base Sepolia: FLASH, mUSD, ArbPool ($1.00), ArbExecutor.
2. Unichain Sepolia: FLASH, mUSD, ArbPool ($1.00), ArbExecutor.
3. Lasna: FlashArbReactive (basePool, uniPool).
4. Setup: RSC `setExecutor(84532, execBase)` + `setExecutor(1301,
   execUni)`; executors `setPool`; fund RSC reserves 0.2 lREACT via
   `SYSTEM.depositTo`; fund each executor's callback reserves via its
   chain's proxy `depositTo` (0.002 ETH each, testnet).
5. Seed: pools 10,000 FLASH + 10,000 mUSD each; executors 1,000 FLASH +
   1,000 mUSD each (from the deployer's 1,000,000 mints).
6. Arm: both pools at $1.00 (spread 0% — no fire, proven by unit test).
7. E2E test 1: set Uni pool to $1.05 (spread 5%) -> expect buy on Base
   (100 mUSD -> 100 FLASH) + sell on Uni (100 FLASH -> 105 mUSD),
   combined profit +5 mUSD, FLASH net 0. Record origin tx, react tx,
   both callback txs, block timestamps -> full-loop latency.
8. E2E test 2 (reverse direction): set Base pool to $1.10 (Uni still
   $1.05, spread ~4.76%) -> expect buy on Uni + sell on Base, profit
   again. Proves the sniper works in both directions, not a one-shot.

## Funding budget
- Sepolia (hunting wallet, 4 Dec): ~0.007 ETH. Lasna: ~0.419 lREACT.
- Base/Unichain Sepolia ETH: hunting wallet starts at 0. Fund by
  bridging Sepolia ETH via the official L1StandardBridge
  (`0xfd0Bf71F60660E2f608ed56e1659C450eB113120` on Sepolia, verified in
  Base docs) for Base Sepolia, and the equivalent Unichain bridge for
  Unichain Sepolia — or via a faucet claim (Alchemy/QuickNode, 0.05-0.1
  ETH per 24h; Alchemy needs 0.001 mainnet ETH on the wallet).
  L2 deploys + callback reserves are cheap (gas ~0.0001-0.001 ETH each).
- Lasna: RSC deploy ~0.15 lREACT, reserves 0.2 lREACT, each `react()`
  ~0.025-0.05 lREACT (AutoSplit measured ~0.048). 0.419 lREACT covers
  deploy + reserves + several reactions; top up via the lREACT faucet
  if needed (0.01 Sepolia ETH -> 1 lREACT).

## Failure modes / honest limits
- Pools are fixed-price test fixtures (see ArbPool). Real DEX prices
  move with trades and have fees/slippage; a production version would
  read a real pool and enforce a minimum profit after gas.
- If an executor runs out of callback reserves (proxy `InDebt`),
  callbacks stop arriving; funds are delayed, never lost — top up via
  proxy `depositTo`.
- If the RSC runs out of lREACT, `react()` stops firing; same top-up story.
- A spread that appears and disappears between price updates is missed
  (Reactive only sees emitted events, not continuous prices).
- Both legs execute as separate callbacks; if one leg's callback fails
  (e.g. executor out of inventory), the other leg still executes — the
  position is then unbalanced until the next opportunity. The demo sizes
  legs from pre-funded inventory so this does not occur in the E2E runs.
- `SYSTEM.getCallbacks(reactTxHash)` returned 0 records on Lasna for
  AutoSplit despite delivered callbacks — not relied upon; delivery is
  proven by executor balances + `Executed` events + callback tx hashes.

## Frontend (separate step)
Single static page, premium design distinct from AutoSplit (not dark+gold):
live spread monitor (both chains' prices, spread %, threshold gauge),
recent arb executions with tx links (origin -> react -> 2 callbacks),
latency readout, profit accounting (combined mUSD across executors).
No mocked data — all values read live from public RPCs.

**Frontend bug found live and fixed (4 Dec 2026):** the first screenshot
of the deployed page showed an "Unavailable — base Executed log query
failed: eth_getLogs is limited to a 200 range" banner. Root cause: the
frontend queried the last 2,000 blocks in one `eth_getLogs` call, but the
Base/Unichain public RPCs cap a single call at 200 blocks. Fix: chunk
all `queryFilter` calls into 150-block ranges (`queryChunked` in
`frontend/app.js`, same pattern as `scripts/deploy.js`). Verified with a
fresh screenshot: no error banner, all panels live. The stale screenshot
was deleted, not shipped.
