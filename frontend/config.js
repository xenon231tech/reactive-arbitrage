/* FlashArb — deployment configuration.
 *
 * PARENT / DEPLOYER: fill in the real addresses from
 * ~/workspace/reactive-arbitrage/deployments.json BEFORE deploying to
 * Vercel. Every address below is currently the zero-address placeholder
 * "0x0000000000000000000000000000000000000000", which app.js treats as
 * "deploying…" — the UI will never invent a value for a missing address.
 *
 * Do NOT put private keys, mnemonics or any secret in this file.
 * This page is read-only: it makes eth_call / eth_getLogs view calls
 * only and never sends a transaction or connects a wallet.
 */
window.FLASHARB_CONFIG = {
  chains: {
    base: {
      name: "Base Sepolia",
      chainId: 84532,
      rpc: "https://sepolia.base.org",
      explorer: "https://sepolia.basescan.org",
      explorerTx: "https://sepolia.basescan.org/tx/",
      explorerAddress: "https://sepolia.basescan.org/address/",
      // TODO: fill from deployments.json — ArbPool on Base Sepolia
      pool: "0xe3AE98A548dC2d8B41080A4626308F52E1Cb6b1a",
      // TODO: fill from deployments.json — ArbExecutor on Base Sepolia
      executor: "0x439a7bbe66281e4Bede8a058CC6AA6D020648517",
      // TODO: fill from deployments.json — FLASH token on Base Sepolia
      flash: "0x5C89EAf1C49854D4A14D1Aa47215D905dBEF69C3",
      // TODO: fill from deployments.json — mUSD token on Base Sepolia
      musd: "0x8b6B3E6cFaF44fD283DD4f83e92ADf426EFECe2c",
      // Callback proxy (official, verified on-chain) — already known.
      callbackProxy: "0x476F44b11F5C942c58f4c8E3d0300E5710743585"
    },
    uni: {
      name: "Unichain Sepolia",
      chainId: 1301,
      rpc: "https://sepolia.unichain.org",
      explorer: "https://sepolia.uniscan.xyz",
      explorerTx: "https://sepolia.uniscan.xyz/tx/",
      explorerAddress: "https://sepolia.uniscan.xyz/address/",
      // TODO: fill from deployments.json — ArbPool on Unichain Sepolia
      pool: "0xe3AE98A548dC2d8B41080A4626308F52E1Cb6b1a",
      // TODO: fill from deployments.json — ArbExecutor on Unichain Sepolia
      executor: "0x439a7bbe66281e4Bede8a058CC6AA6D020648517",
      // TODO: fill from deployments.json — FLASH token on Unichain Sepolia
      flash: "0x5C89EAf1C49854D4A14D1Aa47215D905dBEF69C3",
      // TODO: fill from deployments.json — mUSD token on Unichain Sepolia
      musd: "0x8b6B3E6cFaF44fD283DD4f83e92ADf426EFECe2c",
      // Callback proxy (official, verified on-chain) — already known.
      callbackProxy: "0x775c9B990ADe401060B78D0e98684eEf8d2466C1"
    },
    lasna: {
      name: "Reactive Lasna",
      chainId: 5318007,
      rpc: "https://lasna-rpc.rnk.dev/",
      explorer: "https://lasna.reactscan.net",
      explorerTx: "https://lasna.reactscan.net/tx/",
      explorerAddress: "https://lasna.reactscan.net/address/",
      // TODO: fill from deployments.json — FlashArbReactive on Lasna
      reactive: "0xC88521847198893af1be514D82F2f2e5f8da19d1",
      // Reactive system contract — already known.
      system: "0x8888888888888888888888888888888888888888"
    }
  },

  // Seed inventory given to the two executors at setup: 2,000 FLASH +
  // 2,000 mUSD each (seeded twice, 1,000 + 1,000) = 4,000 + 4,000
  // combined. Profit accounting compares live combined executor
  // balances to this.
  seed: { flash: 4000, musd: 4000 },

  // How far back to query eth_getLogs (public RPCs reject unbounded
  // fromBlock 0). app.js queries [latest - LOG_BLOCK_WINDOW, latest].
  logBlockWindow: 2000,

  // Auto-refresh interval (ms). 0 disables auto-refresh.
  refreshIntervalMs: 30000
};
