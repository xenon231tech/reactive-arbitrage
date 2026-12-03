# FlashArb — Cross-Chain Arbitrage Sniper

**When two chains disagree on a price by 2% or more, FlashArb buys low and sells high — automatically, in seconds, with no bot and no keeper.**

FlashArb is a Track 1 "Every Second Counts" entry for the Reactive Omni
Buildathon (DoraHacks). A Reactive Smart Contract on Reactive Lasna testnet
watches the price of the same asset (FLASH) on Base Sepolia and on Unichain
Sepolia. The moment the cross-chain spread reaches the threshold (default
2%), one reaction fires **two callbacks in the same `react()`** — BUY on the
cheap chain, SELL on the expensive chain. The two legs together are one
arbitrage round: FLASH nets to zero across both executors, mUSD nets
positive by exactly the spread.

## Live deployment (testnet only)

| Contract | Chain | Address |
|---|---|---|
| FLASH token | Base Sepolia (84532) | `0x5C89EAf1C49854D4A14D1Aa47215D905dBEF69C3` |
| mUSD token | Base Sepolia (84532) | `0x8b6B3E6cFaF44fD283DD4f83e92ADf426EFECe2c` |
| ArbPool | Base Sepolia (84532) | `0xe3AE98A548dC2d8B41080A4626308F52E1Cb6b1a` |
| ArbExecutor | Base Sepolia (84532) | `0x439a7bbe66281e4Bede8a058CC6AA6D020648517` |
| FLASH token | Unichain Sepolia (1301) | `0x5C89EAf1C49854D4A14D1Aa47215D905dBEF69C3` |
| mUSD token | Unichain Sepolia (1301) | `0x8b6B3E6cFaF44fD283DD4f83e92ADf426EFECe2c` |
| ArbPool | Unichain Sepolia (1301) | `0xe3AE98A548dC2d8B41080A4626308F52E1Cb6b1a` |
| ArbExecutor | Unichain Sepolia (1301) | `0x439a7bbe66281e4Bede8a058CC6AA6D020648517` |
| FlashArb Reactive (RSC) | Reactive Lasna (5318007) | `0xC88521847198893af1be514D82F2f2e5f8da19d1` |

(The same addresses on both L2s: the deployer nonce was identical on each chain.)

- Website: https://flasharb-xenon231techs-projects.vercel.app/
- Demo video: *(user uploads to YouTube; link added to SUBMISSION.md)*
- Full tx evidence: [`deployments.json`](deployments.json)

## How it works

```
ArbPool price moves (Base) ──┐
                             ├──► RSC (Lasna) compares both prices
ArbPool price moves (Uni) ───┘         │ spread >= 2% ?
                                        │ yes: ONE react(), TWO callbacks
              ┌─────────────────────────┴─────────────────────────┐
              ▼                                                   ▼
   Executor (cheap chain)                              Executor (expensive chain)
   BUY: spend mUSD, receive FLASH                     SELL: spend FLASH, receive mUSD
```

1. Each `ArbPool` holds FLASH + mUSD and swaps at a fixed, owner-set
   price. Every price change emits `PriceUpdated(price, timestamp)`.
2. The RSC subscribes to `PriceUpdated` on **both** pools and keeps the
   latest price per chain in its own state.
3. When a new price makes the spread reach the threshold, the RSC emits
   `ArbOpportunity` and requests two callbacks: buy on the cheap chain,
   sell on the expensive chain (gas limit 1,000,000 each).
4. Sizing is symmetric: the buy leg spends exactly enough mUSD to receive
   100 FLASH; the sell leg spends exactly 100 FLASH. Example at $1.00 vs
   $1.05: buy 100 FLASH for 100 mUSD, sell 100 FLASH for 105 mUSD —
   **profit +5 mUSD, FLASH net 0**.
5. Dedupe: the same price pair never executes twice (the second chain's
   event for the same pair is ignored), so one spread = one round.

## Proven end-to-end (real testnet, no mocks)

Run 4 Dec 2026 on real testnet — both directions, one react each, two
callbacks per react. Latency is measured as **origin event block timestamp
→ slowest callback block timestamp** (both from on-chain data).

**Test 1 — Uni $1.05 vs Base $1.00 (spread 5%)**
- Origin: Uni `setPrice` $1.05 — [`0xf1944397ddefcea9d72c1b9c3285bb774a3709eb1813706ff4fa32072590e622`](https://sepolia.uniscan.xyz/tx/0xf1944397ddefcea9d72c1b9c3285bb774a3709eb1813706ff4fa32072590e622) (block 69473934, ts 1796326362)
- Prime: Base `setPrice` $1.00 — `0xb92d34d39d6efb315aa6ada662fa6f709f95deaeb3e9cc6040cdd7bad55d17d6`
- React: Lasna [`0x4d5410e611a0efc0c7a30170636f2ec5720f571d21e65c347b138c2eea1d397b`](https://lasna.reactscan.net/tx/0x4d5410e611a0efc0c7a30170636f2ec5720f571d21e65c347b138c2eea1d397b) (block 9877393, ts 1796326366 — **4s** after origin)
- BUY on Base (100 mUSD → 100 FLASH): [`0xf8cef5be9eea423254945e1ded72dc7ef3e28f83d7324e807abb2f58decafb95`](https://sepolia.basescan.org/tx/0xf8cef5be9eea423254945e1ded72dc7ef3e28f83d7324e807abb2f58decafb95) (block 67022498, ts 1796326368)
- SELL on Uni (100 FLASH → 105 mUSD): [`0x7c933541f94d1d95e4b0f015ed96c71f998262f6f060de977454d87c2aabdcbe`](https://sepolia.uniscan.xyz/tx/0x7c933541f94d1d95e4b0f015ed96c71f998262f6f060de977454d87c2aabdcbe) (block 69473941, ts 1796326369)
- **Full-loop latency: 7s. Profit: +5.0 mUSD, FLASH net 0.0.**

**Test 2 — Base $1.10 vs Uni $1.05 (spread 4.76%, reverse direction)**
- Origin: Base `setPrice` $1.10 — [`0x17061b20b128a60e49346d55b0e4d02e2f752b299e2c7a6f123b7a2b503eb23d`](https://sepolia.basescan.org/tx/0x17061b20b128a60e49346d55b0e4d02e2f752b299e2c7a6f123b7a2b503eb23d) (block 67022889, ts 1796326446)
- React: Lasna [`0x11af4a8fd2ff007bf18c3c4bcec56c4fb8df919ea69c5c60ada4fc88a72e79dd`](https://lasna.reactscan.net/tx/0x11af4a8fd2ff007bf18c3c4bcec56c4fb8df919ea69c5c60ada4fc88a72e79dd) (block 9877467, ts 1796326446 — **0s** after origin)
- SELL on Base (100 FLASH → 110 mUSD): [`0x3285b83b4ae59c9a7f0a7ae8d2db6100856a90a37a74b9a859342dd137977be4`](https://sepolia.basescan.org/tx/0x3285b83b4ae59c9a7f0a7ae8d2db6100856a90a37a74b9a859342dd137977be4) (block 67022895, ts 1796326447)
- BUY on Uni (105 mUSD → 100 FLASH): [`0xe6e6a10b521ffcf28e7d4e2ae54a1d18583014d49c8ed392442530e8407b3f58`](https://sepolia.uniscan.xyz/tx/0xe6e6a10b521ffcf28e7d4e2ae54a1d18583014d49c8ed392442530e8407b3f58) (block 69474020, ts 1796326448)
- **Full-loop latency: 2s. Profit: +5.0 mUSD, FLASH net 0.0.**

**Cumulative: 4 trades, +10.0 mUSD, FLASH net 0.0.** Full evidence:
[`deployments.json`](deployments.json).

Note on funding: the RSC ended test 2 in debt (0.0066891 lREACT, reserves
0.0) — its reactions cost ~0.042 lREACT across the two tests and the
wallet ran dry. It was topped up 4 Dec 2026 ~05:33 WIB and is active
again: 0.01 Sepolia ETH to the lREACT faucet (tx
`0x69ef1538542e760e669042d14b8925080e3651af38d61e22ea499280bcddeac1`)
credited +1.05 lREACT on Lasna, then 0.2 lREACT deposited to the RSC via
`SYSTEM.depositTo` (tx
`0xff6dbfd109bd58a0b718d595ee3c35ba3bc6f4f872b90693dbfa640828b03652`),
clearing the debt — reserves now 0.1933109 lREACT, debt 0.0 (verified live
via RPC). Hunting wallet after: Lasna 0.8465985 lREACT, Sepolia 0.0400079
ETH. Big top-up 4 Dec 2026 ~05:56 WIB: 0.6 lREACT deposited via
`SYSTEM.depositTo` (tx
`0xc0e59e33f27b603b2062f59016bb2056bfb8b4858e2a394a887da67ea14d0151`),
then 0.01 Sepolia ETH to the faucet (tx
`0xf3d3c6f672f24de13ed44870a0d1bdb9d64a89a7a724595dc0071a1d9c3b6a13`)
credited +1.05 lREACT, then 0.21 lREACT deposited (tx
`0x8e581a4d13174d7c10bab44f3bcc470d7bb92cd5769872cff962236b86c82f7b`) —
reserves now 1.0033109 lREACT, debt 0.0 (verified live via RPC), ~20–40
reactions of runway. Hunting wallet after: Lasna 1.0796595 lREACT,
Sepolia 0.0300079 ETH. Executors remain funded (0.0005 ETH reserves each) with
2,000 FLASH + 2,000 mUSD inventory each. A previous RSC v1 deployment
(`0x3538c6977193B27DCcd7699Ce382724320CEaDA9`) had an `opCode` bug — it
required `opCode == 3` but `PriceUpdated` (no indexed params) is a LOG1
event, so it ignored every price event; its 0.177411 lREACT reserves are
stranded because the Reactive system interface has no withdraw path.
That bug, its diagnosis, and the fix are documented in
[`DESIGN.md`](DESIGN.md).

## Run the tests

```bash
cd foundry
forge test        # 13 FlashArb tests (dual-callback fan-out, dedupe, profit math)
```

Dependencies live in `foundry/lib/` (gitignored, not committed):
`forge-std` v1.16.1, `openzeppelin-contracts`, and the Reactive library
(`reactive-lib-omni`, as documented at docs.reactive.network). Install them
with `forge install` so the layout matches `foundry/remappings.txt`, then
`forge build` / `forge test` work out of the box.

## Operate (testnet)

```bash
cd scripts
node deploy.js check            # balances on all four chains
node deploy.js e2e1             # set Uni price to $1.05 -> expect buy Base + sell Uni
node deploy.js e2e2             # set Base price to $1.10 -> expect buy Uni + sell Base
```

Funding notes: the RSC pays for `react()` in lREACT (reserves via
`SYSTEM.depositTo`, ~0.025–0.05 lREACT per reaction); each executor pays
for its callbacks in native ETH on its chain (reserves via that chain's
callback proxy `depositTo`). A contract in debt stops receiving
events/callbacks until topped up — funds are delayed, never lost.

## What is mock vs real (honest)

- **Mock (labelled test fixture):** the `ArbPool` contracts. They swap at
  a fixed owner-set price with no fees and no slippage curve — the price
  does not move with trades. That is what makes the demo deterministic.
- **Real:** the Reactive detection, the spread math in the RSC, the
  dual-callback fan-out in a single `react()`, the authenticated
  execution in the executors (`onlyServiceProvider` +
  `onlyCallbackSender`), and the profit accounting across both chains.
- In production the pool would be a real DEX pool (e.g. Uniswap v2/v4
  `Sync`/`Swap`) with the same event shape, plus a minimum-profit-after-
  gas check.

## Honest limits

- A spread that appears and disappears between emitted price events is
  missed (Reactive only sees events, not continuous prices).
- The two legs execute as separate callbacks; if one leg's callback
  failed (e.g. executor out of inventory), the other leg would still
  execute and the position would be unbalanced until the next
  opportunity. The demo sizes legs from pre-funded inventory so this
  does not occur in the E2E runs.
- `SYSTEM.getCallbacks(reactTxHash)` returned 0 records on Lasna for
  AutoSplit despite delivered callbacks — not relied upon; delivery is
  proven by executor balances + `Executed` events + callback tx hashes.
- Lasna rejects EIP-1559 (type-2) transactions; all Lasna transactions
  in `scripts/deploy.js` use legacy `gasPrice: 100 gwei`.
- Base Sepolia blocks are ~200ms: use timestamps, not block counts, for
  any timers (per the official track brief).

## Repo layout

```
DESIGN.md            — design decisions, funding budget, failure modes
deployments.json     — live addresses, tx hashes, e2e evidence
foundry/             — Forge project (src/, test/)
  src/FlashToken.sol src/ArbPool.sol src/ArbExecutor.sol src/FlashArbReactive.sol
scripts/deploy.js    — bridge / deploy / fund / configure / e2e driver (Node + ethers v6)
frontend/            — static page: live spread monitor + arb rounds (real RPC data)
```

## Hackathon

Reactive Omni Buildathon, DoraHacks — Track 1 "Every Second Counts".
Submission deadline 6 Dec 2026 03:00 WIB (5 Dec 20:00 UTC).
See [`SUBMISSION.md`](SUBMISSION.md).
