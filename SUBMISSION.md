# FlashArb — DoraHacks submission draft
## Reactive Omni Buildathon · Track 1 "Every Second Counts"

> **DO NOT SUBMIT YET** — parent agent verifies first, then submits.
> Placeholders marked [TODO].

## Form fields

- **Name:** FlashArb
- **Brief:** When two chains disagree on a price by 2% or more, FlashArb buys low and sells high — automatically, in seconds, with no bot and no keeper. One Reactive reaction fires two callbacks: buy on the cheap chain, sell on the expensive chain.
- **Tags:** Reactive Network, DeFi, Cross-chain, Arbitrage, Automation, Solidity, Base Sepolia, Unichain Sepolia
- **Website:** https://flasharb-xenon231techs-projects.vercel.app/
- **GitHub:** https://github.com/xenon231tech/reactive-arbitrage
- **Video:** https://youtu.be/2WFHirFYUI8 (uploaded to YouTube by user 4 Dec 2026 ~06:06 WIB, title "FlashArb: Cross-Chain Arbitrage in 2 Seconds with Reactive Network | Reactive Omni Buildathon"). Mirror (live, 1:15, 1920x1080, 7,192,312 bytes, verified HTTP 200): https://flasharb-xenon231techs-projects.vercel.app/demo-video.mp4
- **Blockchain:** Reactive Network (Lasna testnet) · Base Sepolia · Unichain Sepolia

## Description (for the DoraHacks description box)

FlashArb is a cross-chain arbitrage sniper. A Reactive Smart Contract on
Reactive Lasna testnet watches the price of the same asset (FLASH) on Base
Sepolia and on Unichain Sepolia. The moment the cross-chain spread reaches
the threshold (default 2%), one `react()` fires **two callbacks in the same
reaction** — BUY on the cheap chain, SELL on the expensive chain. The two
legs together are one arbitrage round: FLASH nets to zero across both
executors, mUSD nets positive by exactly the spread. No bot, no keeper, no
off-chain service — the speed comes from Reactive itself.

**How Reactive powers it (the core, not a bolt-on):** the RSC subscribes to
`PriceUpdated` on both pools and keeps the latest price per chain. When a
new price makes the spread reach 2%, it emits `ArbOpportunity` and requests
both callbacks in the same `react()`. If Reactive stops, nothing trades —
the arbitrage IS the reactive contract.

**Live on testnet (verified end-to-end TWICE, both directions):**

- FLASH / mUSD (both chains, same addresses): `0x5C89EAf1C49854D4A14D1Aa47215D905dBEF69C3` / `0x8b6B3E6cFaF44fD283DD4f83e92ADf426EFECe2c`
- ArbPool (both chains): `0xe3AE98A548dC2d8B41080A4626308F52E1Cb6b1a`
- ArbExecutor (both chains): `0x439a7bbe66281e4Bede8a058CC6AA6D020648517`
- Reactive contract (Lasna): `0xC88521847198893af1be514D82F2f2e5f8da19d1`

**Latency — measured as origin event block timestamp → slowest callback
block timestamp, all on-chain:**

Test 1 — Uni $1.05 vs Base $1.00 (spread 5%), full loop **7s** (react 4s):
origin `0xf1944397ddefcea9d72c1b9c3285bb774a3709eb1813706ff4fa32072590e622`,
react `0x4d5410e611a0efc0c7a30170636f2ec5720f571d21e65c347b138c2eea1d397b`,
BUY Base `0xf8cef5be9eea423254945e1ded72dc7ef3e28f83d7324e807abb2f58decafb95`
(100 mUSD → 100 FLASH),
SELL Uni `0x7c933541f94d1d95e4b0f015ed96c71f998262f6f060de977454d87c2aabdcbe`
(100 FLASH → 105 mUSD).
Profit: **+5.0 mUSD, FLASH net 0.0.**

Test 2 — Base $1.10 vs Uni $1.05 (spread 4.76%, reverse direction), full loop
**2s** (react 0s):
origin `0x17061b20b128a60e49346d55b0e4d02e2f752b299e2c7a6f123b7a2b503eb23d`,
react `0x11af4a8fd2ff007bf18c3c4bcec56c4fb8df919ea69c5c60ada4fc88a72e79dd`,
SELL Base `0x3285b83b4ae59c9a7f0a7ae8d2db6100856a90a37a74b9a859342dd137977be4`
(100 FLASH → 110 mUSD),
BUY Uni `0xe6e6a10b521ffcf28e7d4e2ae54a1d18583014d49c8ed392442530e8407b3f58`
(105 mUSD → 100 FLASH).
Profit: **+5.0 mUSD, FLASH net 0.0.**

Cumulative: 4 trades, **+10.0 mUSD**, FLASH net 0.0. Full evidence:
`deployments.json` in the repo.

**Honest limits:** the pools are fixed-price test fixtures (owner-set
price, no fees/slippage) so the demo is deterministic — the Reactive
detection, spread math, dual-callback fan-out and authenticated execution
are real. A spread that appears and disappears between emitted events is
missed. The two legs are separate callbacks; if one leg failed, the
position would be unbalanced until the next opportunity (demo legs are
sized from pre-funded inventory). After test 2 the RSC was in debt
(0.0066891 lREACT) and suspended; it was topped up 4 Dec 2026 ~05:33 WIB
(faucet tx `0x69ef1538542e760e669042d14b8925080e3651af38d61e22ea499280bcddeac1`,
depositTo tx `0xff6dbfd109bd58a0b718d595ee3c35ba3bc6f4f872b90693dbfa640828b03652`)
and topped up again ~06:00 WIB to **reserves 1.0033109 lREACT, debt 0.0**
(verified live via RPC) — big top-up txs: deposit 0.6 lREACT
`0xc0e59e33f27b603b2062f59016bb2056bfb8b4858e2a394a887da67ea14d0151`, faucet
0.01 Sepolia ETH
`0xf3d3c6f672f24de13ed44870a0d1bdb9d64a89a7a724595dc0071a1d9c3b6a13`,
deposit 0.21 lREACT
`0x8e581a4d13174d7c10bab44f3bcc470d7bb92cd5769872cff962236b86c82f7b`.
Hunting wallet still holds 1.0796595 lREACT as backup.

## Submission checklist

- [x] Repo link — https://github.com/xenon231tech/reactive-arbitrage (pushed 4 Dec 2026 ~03:09 WIB, commit adf242e2fc82a0dc8b46072d08ca632797d62013, 19 files; provider "Initial commit" 9e90ead3 sits underneath)
- [x] Reactive contract address: `0xC88521847198893af1be514D82F2f2e5f8da19d1` (Lasna)
- [x] Destination contract addresses: `0x439a7bbe66281e4Bede8a058CC6AA6D020648517` (Base Sepolia + Unichain Sepolia)
- [x] Transaction hashes: see Description above + `deployments.json`
- [x] Demo video (max 3 min) — https://flasharb-xenon231techs-projects.vercel.app/demo-video.mp4 (1:15, 1920x1080, narrated, verified 200 + 7,192,312 bytes, 4 Dec 2026). YouTube upload is the user's step.
- [x] Frontend deployed — https://flasharb-xenon231techs-projects.vercel.app/ (verified 200, SSO off, 4 Dec 2026)
- [ ] Submit on DoraHacks — user's step, with parent's copy-paste values
