#!/usr/bin/env node
// FlashArb deploy + operate script.
// Hunting wallet ONLY, testnet ONLY. Reads the wallet key DIRECTLY from its
// file (never printed, never written anywhere else).
// Usage: node deploy.js <bridge|check|deploy-base|deploy-uni|deploy-reactive|setup|seed|e2e1|e2e2|status> [args]
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");

const ROOT = path.resolve(__dirname, "..");
const DEPLOYMENTS = path.join(ROOT, "deployments.json");
const WALLET_FILE = path.join(process.env.HOME, ".config/wallets/agent-evm-2026-11-12.json");

const SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
const LASNA_RPC = "https://lasna-rpc.rnk.dev/";
const BASE_RPC = "https://sepolia.base.org";
const UNI_RPC = "https://sepolia.unichain.org";
const SEPOLIA_CHAIN_ID = 11155111;
const LASNA_CHAIN_ID = 5318007;
const BASE_CHAIN_ID = 84532;
const UNI_CHAIN_ID = 1301;
const SYSTEM = "0x8888888888888888888888888888888888888888";
const BASE_PROXY = "0x476F44b11F5C942c58f4c8E3d0300E5710743585";
const UNI_PROXY = "0x775c9B990ADe401060B78D0e98684eEf8d2466C1";
const FAUCET_SEPOLIA = "0x9b9BB25f1A81078C544C829c5EB7822d747Cf434";
// Official OP-Stack bridges on Ethereum Sepolia (verified in Base docs + Uniswap docs).
const BASE_BRIDGE = "0xfd0Bf71F60660E2f608ed56e1659C450eB113120";
const UNI_BRIDGE = "0xea58fcA6849d79EAd1f26608855c2D6407d54Ce2";

const BRIDGE_ABI = ["function depositETH(uint32 _minGasLimit, bytes _extraData) external payable"];
const SYSTEM_ABI = [
  "function depositTo(address) payable",
  "function debt(address) view returns (uint256)",
  "function reserves(address) view returns (uint256)",
];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Lasna (CometBFT) rejects EIP-1559 type-2 txs — use legacy gasPrice.
const LASNA_TX = { gasPrice: ethers.parseUnits("100", "gwei") };

function loadDeployments() {
  try { return JSON.parse(fs.readFileSync(DEPLOYMENTS, "utf8")); } catch { return {}; }
}
function saveDeployments(d) { fs.writeFileSync(DEPLOYMENTS, JSON.stringify(d, null, 2) + "\n"); }
function artifact(name) {
  const p = path.join(ROOT, "foundry/out", `${name}.sol`, `${name}.json`);
  return JSON.parse(fs.readFileSync(p, "utf8"));
}
function walletFor(rpc) {
  const key = JSON.parse(fs.readFileSync(WALLET_FILE, "utf8")).privateKey;
  return new ethers.Wallet(key, new ethers.JsonRpcProvider(rpc));
}
async function deployContract(wallet, name, args, overrides = {}) {
  const art = artifact(name);
  const f = new ethers.ContractFactory(art.abi, art.bytecode, wallet);
  const c = await f.deploy(...args, overrides);
  console.log(`  ${name} deploy tx:`, c.deploymentTransaction().hash);
  await c.waitForDeployment();
  const addr = await c.getAddress();
  console.log(`  ${name}:`, addr);
  return { contract: c, address: addr, tx: c.deploymentTransaction().hash };
}

async function cmdBridge() {
  // Bridge 0.0025 Sepolia ETH -> Base Sepolia, 0.0025 -> Unichain Sepolia.
  const w = walletFor(SEPOLIA_RPC);
  console.log("deployer:", w.address, "Sepolia ETH:", ethers.formatEther(await w.provider.getBalance(w.address)));
  for (const [name, bridge] of [["Base", BASE_BRIDGE], ["Unichain", UNI_BRIDGE]]) {
    const code = await w.provider.getCode(bridge);
    console.log(`${name} bridge ${bridge} code len:`, code.length);
    if (code.length < 10) throw new Error(`${name} bridge has no code — abort`);
  }
  const d = loadDeployments();
  d.bridge = d.bridge || {};
  for (const [name, bridge] of [["base", BASE_BRIDGE], ["uni", UNI_BRIDGE]]) {
    const b = new ethers.Contract(bridge, BRIDGE_ABI, w);
    const tx = await b.depositETH(200000, "0x", { value: ethers.parseEther("0.0025") });
    console.log(`${name} bridge tx:`, tx.hash);
    await tx.wait();
    d.bridge[name] = { bridge, tx: tx.hash, amount: "0.0025" };
    saveDeployments(d);
  }
  console.log("Bridge deposits sent. L2 credit usually lands in 1-10 min; run: node deploy.js check");
}

async function cmdCheck() {
  const d = loadDeployments();
  const addrs = {
    Sepolia: [SEPOLIA_RPC, "ETH"],
    Lasna: [LASNA_RPC, "lREACT"],
    BaseSepolia: [BASE_RPC, "ETH"],
    UnichainSepolia: [UNI_RPC, "ETH"],
  };
  for (const [name, [rpc, sym]] of Object.entries(addrs)) {
    const w = walletFor(rpc);
    console.log(`${name}: ${ethers.formatEther(await w.provider.getBalance(w.address))} ${sym} (block ${await w.provider.getBlockNumber()})`);
  }
  if (d.reactive) {
    const lw = walletFor(LASNA_RPC);
    const sys = new ethers.Contract(SYSTEM, SYSTEM_ABI, lw);
    console.log("RSC reserves:", ethers.formatEther(await sys.reserves(d.reactive.address)), "lREACT");
  }
  for (const [key, rpc, proxy] of [["base", BASE_RPC, BASE_PROXY], ["uni", UNI_RPC, UNI_PROXY]]) {
    if (d[key]?.executor) {
      const w = walletFor(rpc);
      const p = new ethers.Contract(proxy, SYSTEM_ABI, w);
      console.log(`${key} executor reserves:`, ethers.formatEther(await p.reserves(d[key].executor.address)), "ETH");
    }
  }
}

async function cmdDeployChain(chain) {
  const isBase = chain === "base";
  const rpc = isBase ? BASE_RPC : UNI_RPC;
  const proxy = isBase ? BASE_PROXY : UNI_PROXY;
  const d = loadDeployments();
  const w = walletFor(rpc);
  console.log(`${chain} deployer:`, w.address, "ETH:", ethers.formatEther(await w.provider.getBalance(w.address)));
  const out = {};
  const flash = await deployContract(w, "FlashToken", ["FlashArb Token", "FLASH"]);
  out.flash = { address: flash.address, tx: flash.tx };
  const musd = await deployContract(w, "FlashToken", ["Mock USD", "mUSD"]);
  out.musd = { address: musd.address, tx: musd.tx };
  const pool = await deployContract(w, "ArbPool", [flash.address, musd.address, ethers.parseEther("1"), w.address]);
  out.pool = { address: pool.address, tx: pool.tx, price: "1.0" };
  // Executor needs the RSC address; deploy it after the RSC exists. If the
  // RSC is not deployed yet, deploy pool/tokens now and executor later.
  if (d.reactive?.address) {
    const exec = await deployContract(w, "ArbExecutor", [proxy, d.reactive.address, flash.address, musd.address, w.address]);
    out.executor = { address: exec.address, tx: exec.tx };
  } else {
    console.log("  (no RSC yet — run deploy-reactive, then deploy-executor)");
  }
  d[chain] = { ...(d[chain] || {}), ...out };
  saveDeployments(d);
  console.log(`${chain.toUpperCase()} DONE`);
}

async function cmdDeployExecutor(chain) {
  const isBase = chain === "base";
  const rpc = isBase ? BASE_RPC : UNI_RPC;
  const proxy = isBase ? BASE_PROXY : UNI_PROXY;
  const d = loadDeployments();
  if (!d.reactive?.address) throw new Error("deploy reactive first");
  if (!d[chain]?.flash) throw new Error(`deploy ${chain} tokens+pool first`);
  const w = walletFor(rpc);
  const exec = await deployContract(w, "ArbExecutor", [proxy, d.reactive.address, d[chain].flash.address, d[chain].musd.address, w.address]);
  d[chain].executor = { address: exec.address, tx: exec.tx };
  saveDeployments(d);
  console.log(`${chain} EXECUTOR:`, exec.address);
}

async function cmdDeployReactive() {
  const d = loadDeployments();
  if (!d.base?.pool || !d.uni?.pool) throw new Error("deploy both chains first");
  const w = walletFor(LASNA_RPC);
  console.log("Lasna deployer:", w.address, "lREACT:", ethers.formatEther(await w.provider.getBalance(w.address)));
  // NOTE: Lasna's eth_estimateGas fails for this CREATE ("contract creation
  // code storage out of gas") — pass an explicit gas limit instead.
  const r = await deployContract(w, "FlashArbReactive", [d.base.pool.address, d.uni.pool.address, w.address], { gasLimit: 1400000, ...LASNA_TX });
  const block = await w.provider.getBlockNumber();
  d.reactive = { address: r.address, tx: r.tx, deployBlock: block };
  saveDeployments(d);
  console.log("REACTIVE (Lasna):", r.address);
}

async function cmdFaucet() {
  // Send 0.001 Sepolia ETH to the lREACT faucet -> 0.1 lREACT on Lasna.
  const w = walletFor(SEPOLIA_RPC);
  console.log("Sepolia ETH before:", ethers.formatEther(await w.provider.getBalance(w.address)));
  const tx = await w.sendTransaction({ to: FAUCET_SEPOLIA, value: ethers.parseEther("0.00009") });
  console.log("faucet tx:", tx.hash);
  await tx.wait();
  const lw = walletFor(LASNA_RPC);
  const beforeBal = await lw.provider.getBalance(lw.address);
  for (let i = 0; i < 12; i++) {
    const bal = await lw.provider.getBalance(lw.address);
    console.log(`Lasna balance check ${i + 1}: ${ethers.formatEther(bal)} lREACT`);
    if (bal > beforeBal) return;
    await sleep(10000);
  }
  console.log("WARNING: lREACT top-up not yet visible after 2 min");
}

async function cmdSetup() {
  const d = loadDeployments();
  if (!d.reactive || !d.base?.executor || !d.uni?.executor) throw new Error("deploy reactive + both executors first");
  // 1. RSC: set executors (Lasna, legacy gas) — skip if already correct.
  const lw = walletFor(LASNA_RPC);
  const r = new ethers.Contract(d.reactive.address, artifact("FlashArbReactive").abi, lw);
  for (const [chainId, key] of [[BASE_CHAIN_ID, "base"], [UNI_CHAIN_ID, "uni"]]) {
    const current = await r.executorOf(chainId);
    if (current.toLowerCase() === d[key].executor.address.toLowerCase()) {
      console.log(`executorOf ${key} already set:`, current);
      continue;
    }
    const tx = await r.setExecutor(chainId, d[key].executor.address, LASNA_TX);
    console.log(`setExecutor ${key} tx:`, tx.hash);
    await tx.wait();
  }
  console.log("executorOf base:", await r.executorOf(BASE_CHAIN_ID));
  console.log("executorOf uni:", await r.executorOf(UNI_CHAIN_ID));
  // 2. Fund RSC reserves via SYSTEM.depositTo. NOTE: Lasna's
  //    eth_estimateGas is unreliable for this call (spurious revert), so
  //    send with an explicit gas limit. Leave 0.007 for the tx's own gas.
  const sys = new ethers.Contract(SYSTEM, SYSTEM_ABI, lw);
  const lasnaBal = await lw.provider.getBalance(lw.address);
  let depositAmt = ethers.parseEther("0.2");
  const maxAffordable = lasnaBal - ethers.parseEther("0.007");
  if (maxAffordable < depositAmt) depositAmt = maxAffordable;
  console.log(`Lasna wallet: ${ethers.formatEther(lasnaBal)} lREACT, depositing ${ethers.formatEther(depositAmt)} to RSC`);
  if (depositAmt <= 0n) throw new Error("no lREACT left to fund RSC reserves — top up via faucet first");
  let tx = await sys.depositTo(d.reactive.address, { value: depositAmt, gasLimit: 60000, ...LASNA_TX });
  console.log("depositTo RSC tx:", tx.hash);
  await tx.wait();
  console.log("RSC reserves:", ethers.formatEther(await sys.reserves(d.reactive.address)), "lREACT");
  // 3. Executors: setPool + fund callback reserves 0.001 ETH each.
  for (const [key, rpc, proxy] of [["base", BASE_RPC, BASE_PROXY], ["uni", UNI_RPC, UNI_PROXY]]) {
    const w = walletFor(rpc);
    const e = new ethers.Contract(d[key].executor.address, artifact("ArbExecutor").abi, w);
    tx = await e.setPool(d[key].pool.address);
    console.log(`${key} setPool tx:`, tx.hash);
    await tx.wait();
    console.log(`${key} pool:`, await e.pool());
    const p = new ethers.Contract(proxy, SYSTEM_ABI, w);
    tx = await p.depositTo(d[key].executor.address, { value: ethers.parseEther("0.0005") });
    console.log(`${key} depositTo executor tx:`, tx.hash);
    await tx.wait();
    console.log(`${key} executor reserves:`, ethers.formatEther(await p.reserves(d[key].executor.address)), "ETH");
  }
  d.setup = { done: true };
  saveDeployments(d);
  console.log("SETUP DONE");
}

async function cmdSeed() {
  const d = loadDeployments();
  if (!d.setup) throw new Error("run setup first");
  for (const key of ["base", "uni"]) {
    const rpc = key === "base" ? BASE_RPC : UNI_RPC;
    const w = walletFor(rpc);
    const flash = new ethers.Contract(d[key].flash.address, artifact("FlashToken").abi, w);
    const musd = new ethers.Contract(d[key].musd.address, artifact("FlashToken").abi, w);
    for (const [token, name] of [[flash, "FLASH"], [musd, "mUSD"]]) {
      for (const [to, amount] of [[d[key].pool.address, "10000"], [d[key].executor.address, "1000"]]) {
        const tx = await token.transfer(to, ethers.parseEther(amount));
        console.log(`${key} ${amount} ${name} -> ${to.slice(0, 10)}... tx:`, tx.hash);
        await tx.wait();
      }
    }
    console.log(`${key} pool FLASH:`, ethers.formatEther(await flash.balanceOf(d[key].pool.address)), "mUSD:", ethers.formatEther(await musd.balanceOf(d[key].pool.address)));
    console.log(`${key} exec FLASH:`, ethers.formatEther(await flash.balanceOf(d[key].executor.address)), "mUSD:", ethers.formatEther(await musd.balanceOf(d[key].executor.address)));
  }
  d.seed = { done: true };
  saveDeployments(d);
  console.log("SEED DONE");
}

async function execBalances() {
  const d = loadDeployments();
  const out = {};
  for (const key of ["base", "uni"]) {
    const rpc = key === "base" ? BASE_RPC : UNI_RPC;
    const w = walletFor(rpc);
    const flash = new ethers.Contract(d[key].flash.address, artifact("FlashToken").abi, w.provider);
    const musd = new ethers.Contract(d[key].musd.address, artifact("FlashToken").abi, w.provider);
    const exec = new ethers.Contract(d[key].executor.address, artifact("ArbExecutor").abi, w.provider);
    out[key] = {
      flash: await flash.balanceOf(d[key].executor.address),
      musd: await musd.balanceOf(d[key].executor.address),
      trades: await exec.tradesExecuted(),
    };
  }
  return out;
}

async function queryChunked(contract, filter, fromBlock, toBlock) {
  // Public RPCs cap eth_getLogs at a 200-block range — chunk it.
  const out = [];
  for (let from = fromBlock; from <= toBlock; from += 150) {
    const to = Math.min(toBlock, from + 149);
    out.push(...(await contract.queryFilter(filter, from, to)));
  }
  return out;
}

async function cmdE2E(testNo, targetChain, newPriceEther) {
  // testNo 1: set Uni price to 1.05 (buy Base, sell Uni). testNo 2: set Base
  // price to 1.10 (buy Uni, sell Base). Usage: node deploy.js e2e1 / e2e2
  const d = loadDeployments();
  const key = targetChain;
  const rpc = key === "base" ? BASE_RPC : UNI_RPC;
  const w = walletFor(rpc);
  const pool = new ethers.Contract(d[key].pool.address, artifact("ArbPool").abi, w);
  const before = await execBalances();
  console.log("balances before:", JSON.stringify(before, (k, v) => typeof v === "bigint" ? v.toString() : v));
  const price = ethers.parseEther(newPriceEther);
  const tx = await pool.setPrice(price);
  console.log(`setPrice ${key} -> ${newPriceEther} tx:`, tx.hash);
  const receipt = await tx.wait();
  const originBlock = await w.provider.getBlock(receipt.blockNumber);
  console.log("origin block:", receipt.blockNumber, "timestamp:", originBlock.timestamp);
  let primeTx = null;
  if (testNo === 1) {
    // The RSC has never seen a Base price (pool constructor events predate
    // the RSC subscription), so re-emit Base $1.00 to complete the pair —
    // this second event is what makes the RSC see both prices and fire.
    const otherKey = key === "base" ? "uni" : "base";
    const otherRpc = otherKey === "base" ? BASE_RPC : UNI_RPC;
    const ow = walletFor(otherRpc);
    const opool = new ethers.Contract(d[otherKey].pool.address, artifact("ArbPool").abi, ow);
    primeTx = await opool.setPrice(ethers.parseEther("1"));
    console.log(`prime setPrice ${otherKey} -> 1.00 tx:`, primeTx.hash);
    await primeTx.wait();
  }
  const started = Date.now();
  // Poll executor trades + balances (up to 6 min). Both legs must land.
  const tradesBefore = Number(before.base.trades) + Number(before.uni.trades);
  let after = before;
  for (let i = 0; i < 36; i++) {
    await sleep(10000);
    after = await execBalances();
    const trades = Number(after.base.trades) + Number(after.uni.trades);
    console.log(`  poll ${i + 1} (${Math.round((Date.now() - started) / 1000)}s): trades total ${trades} (was ${tradesBefore})`);
    if (trades >= tradesBefore + 2) break;
  }
  const musdBefore = before.base.musd + before.uni.musd;
  const musdAfter = after.base.musd + after.uni.musd;
  const flashBefore = before.base.flash + before.uni.flash;
  const flashAfter = after.base.flash + after.uni.flash;
  const result = {
    originTx: tx.hash,
    primeTx: primeTx ? primeTx.hash : null,
    originChain: key,
    originBlock: receipt.blockNumber,
    originTimestamp: originBlock.timestamp,
    newPrice: newPriceEther,
    tradesBefore,
    tradesAfter: Number(after.base.trades) + Number(after.uni.trades),
    musdDelta: ethers.formatEther(musdAfter - musdBefore),
    flashDelta: ethers.formatEther(flashAfter - flashBefore),
    pollSeconds: Math.round((Date.now() - started) / 1000),
  };
  console.log("E2E RESULT:", JSON.stringify(result, null, 2));
  d.e2e = d.e2e || {};
  d.e2e[`test${testNo}`] = result;
  saveDeployments(d);
  // Fetch callback txs from Executed events. NOTE: block numbers differ per
  // chain, so query each chain's own recent range and filter by timestamp.
  for (const k of ["base", "uni"]) {
    const rp = k === "base" ? BASE_RPC : UNI_RPC;
    const wp = walletFor(rp);
    const exec = new ethers.Contract(d[k].executor.address, artifact("ArbExecutor").abi, wp.provider);
    const head = await wp.provider.getBlockNumber();
    const events = await queryChunked(exec, exec.filters.Executed, Math.max(0, head - 300), head);
    console.log(`${k} Executed events (last 300 blocks):`, events.map((e) => `${e.transactionHash.slice(0, 18)}... dir=${e.args[1]} in=${ethers.formatEther(e.args[2])} out=${ethers.formatEther(e.args[3])}`));
    for (const e of events) {
      const b = await wp.provider.getBlock(e.blockNumber);
      if (b.timestamp >= originBlock.timestamp - 5) {
        d.e2e[`test${testNo}`][`${k}CallbackTx`] = e.transactionHash;
        d.e2e[`test${testNo}`][`${k}CallbackBlock`] = e.blockNumber;
        d.e2e[`test${testNo}`][`${k}CallbackTimestamp`] = b.timestamp;
      }
    }
  }
  // Fetch Lasna react txs from PriceSeen/ArbOpportunity events (chunked).
  const lw = walletFor(LASNA_RPC);
  const rsc = new ethers.Contract(d.reactive.address, artifact("FlashArbReactive").abi, lw.provider);
  const headL = await lw.provider.getBlockNumber();
  const opps = await queryChunked(rsc, rsc.filters.ArbOpportunity, Math.max(0, headL - 1500), headL);
  console.log("Lasna ArbOpportunity events:", opps.map((e) => `${e.transactionHash.slice(0, 18)}... spreadBps=${e.args[4]} block=${e.blockNumber}`));
  for (const e of opps) {
    const b = await lw.provider.getBlock(e.blockNumber);
    console.log(`  react tx ${e.transactionHash} blockTs=${b.timestamp} (originTs=${originBlock.timestamp}, delta=${b.timestamp - originBlock.timestamp}s)`);
    d.e2e[`test${testNo}`].reactTx = e.transactionHash;
    d.e2e[`test${testNo}`].reactBlock = e.blockNumber;
    d.e2e[`test${testNo}`].reactTimestamp = b.timestamp;
  }
  // Full-loop latency: origin event block timestamp -> slowest callback block timestamp.
  const cbTs = [d.e2e[`test${testNo}`].baseCallbackTimestamp, d.e2e[`test${testNo}`].uniCallbackTimestamp].filter(Boolean);
  if (cbTs.length) {
    d.e2e[`test${testNo}`].fullLoopLatencySec = Math.max(...cbTs) - originBlock.timestamp;
    d.e2e[`test${testNo}`].reactLatencySec = (d.e2e[`test${testNo}`].reactTimestamp || originBlock.timestamp) - originBlock.timestamp;
    console.log(`FULL-LOOP LATENCY: ${d.e2e[`test${testNo}`].fullLoopLatencySec}s (origin -> slowest callback); react latency ${d.e2e[`test${testNo}`].reactLatencySec}s`);
  }
  saveDeployments(d);
}

async function cmdStatus() {
  const d = loadDeployments();
  console.log(JSON.stringify(d, null, 2));
  await cmdCheck();
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === "bridge") await cmdBridge();
  else if (cmd === "faucet") await cmdFaucet();
  else if (cmd === "check") await cmdCheck();
  else if (cmd === "deploy-base") await cmdDeployChain("base");
  else if (cmd === "deploy-uni") await cmdDeployChain("uni");
  else if (cmd === "deploy-executor-base") await cmdDeployExecutor("base");
  else if (cmd === "deploy-executor-uni") await cmdDeployExecutor("uni");
  else if (cmd === "deploy-reactive") await cmdDeployReactive();
  else if (cmd === "setup") await cmdSetup();
  else if (cmd === "seed") await cmdSeed();
  else if (cmd === "e2e1") await cmdE2E(1, "uni", "1.05");
  else if (cmd === "e2e2") await cmdE2E(2, "base", "1.10");
  else if (cmd === "status") await cmdStatus();
  else console.log("usage: bridge|check|deploy-base|deploy-uni|deploy-reactive|deploy-executor-base|deploy-executor-uni|setup|seed|e2e1|e2e2|status");
}
main().catch((e) => { console.error("ERROR:", e); process.exit(1); });
