/* FlashArb frontend — read-only live dashboard.
 *
 * Reads ONLY from public RPCs via ethers v6 (CDN) using the addresses in
 * config.js (window.FLASHARB_CONFIG). Never hardcodes a contract address.
 * Never sends a transaction, never connects a wallet, never invents a
 * number: a placeholder (zero) address renders as "deploying…" and that
 * panel's reads are skipped. Log queries are bounded to the last
 * LOG_BLOCK_WINDOW blocks (public RPCs reject unbounded fromBlock 0).
 *
 * Contract ABIs below match foundry/src exactly:
 *  ArbPool:      price() view; PriceUpdated(uint256,uint256)
 *  ArbExecutor:  tradesExecuted, totalBoughtFlash, totalSoldFlash,
 *                totalMusdSpent, totalMusdReceived;
 *                Executed(address indexed reactive, uint8 indexed direction,
 *                uint256 amountIn, uint256 amountOut, uint256 price,
 *                uint256 tradesExecuted)
 *  FlashArbReactive: thresholdBps, tradeFlashAmount, totalOpportunities,
 *                totalCallbacksRequested, lastExecutedBasePrice,
 *                lastExecutedUniPrice, lastExecutedAt, priceOf(uint256),
 *                executorOf(uint256), basePool, uniPool;
 *                PriceSeen(uint256 indexed chainId, uint256 price, uint256 txHash)
 *                ArbOpportunity(uint256 indexed cheapChainId,
 *                uint256 indexed expensiveChainId, uint256 cheapPrice,
 *                uint256 expensivePrice, uint256 spreadBps,
 *                uint256 buyAmountMusd, uint256 sellAmountFlash)
 */
(function () {
  "use strict";

  var ZERO = "0x0000000000000000000000000000000000000000";
  var CFG = window.FLASHARB_CONFIG || {};
  var CHAINS = CFG.chains || {};
  var BASE = CHAINS.base || {};
  var UNI = CHAINS.uni || {};
  var LASNA = CHAINS.lasna || {};
  var SEED = CFG.seed || { flash: 2000, musd: 2000 };
  var LOG_WINDOW = CFG.logBlockWindow || 2000;
  var REFRESH_MS = CFG.refreshIntervalMs || 30000;
  var GAUGE_MAX_PCT = 10; // gauge scale 0–10%

  var POOL_ABI = [
    "function price() view returns (uint256)",
    "event PriceUpdated(uint256 price, uint256 timestamp)"
  ];
  var EXECUTOR_ABI = [
    "function tradesExecuted() view returns (uint256)",
    "function totalBoughtFlash() view returns (uint256)",
    "function totalSoldFlash() view returns (uint256)",
    "function totalMusdSpent() view returns (uint256)",
    "function totalMusdReceived() view returns (uint256)",
    "function pool() view returns (address)",
    "event Executed(address indexed reactive, uint8 indexed direction, uint256 amountIn, uint256 amountOut, uint256 price, uint256 tradesExecuted)"
  ];
  var REACTIVE_ABI = [
    "function thresholdBps() view returns (uint256)",
    "function tradeFlashAmount() view returns (uint256)",
    "function totalOpportunities() view returns (uint256)",
    "function totalCallbacksRequested() view returns (uint256)",
    "function lastExecutedBasePrice() view returns (uint256)",
    "function lastExecutedUniPrice() view returns (uint256)",
    "function lastExecutedAt() view returns (uint256)",
    "function priceOf(uint256 chainId) view returns (uint256)",
    "function executorOf(uint256 chainId) view returns (address)",
    "function basePool() view returns (address)",
    "function uniPool() view returns (address)",
    "event PriceSeen(uint256 indexed chainId, uint256 price, uint256 txHash)",
    "event ArbOpportunity(uint256 indexed cheapChainId, uint256 indexed expensiveChainId, uint256 cheapPrice, uint256 expensivePrice, uint256 spreadBps, uint256 buyAmountMusd, uint256 sellAmountFlash)"
  ];
  var TOKEN_ABI = ["function balanceOf(address account) view returns (uint256)"];

  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function isPlaceholder(a) {
    return !a || typeof a !== "string" || a.toLowerCase() === ZERO || a.indexOf("TODO") !== -1;
  }
  function shortAddr(a) { return a ? a.slice(0, 6) + "..." + a.slice(-4) : a; }
  function fmtUnits(v, dec) {
    try { return ethers.formatUnits(v, dec == null ? 18 : dec); } catch (e) { return String(v); }
  }
  function fmtNum(n, dp) {
    var x = Number(n);
    if (!isFinite(x)) return "—";
    return x.toLocaleString("en-US", { minimumFractionDigits: dp == null ? 2 : dp, maximumFractionDigits: dp == null ? 2 : dp });
  }
  function fmtPrice(v) { // 18-decimals mUSD per FLASH -> $x.xx
    try { return "$" + fmtNum(ethers.formatUnits(v, 18), 4).replace(/0+$/, "").replace(/\.$/, ".00"); }
    catch (e) { return "—"; }
  }
  function fmtPrice2(v) {
    try { return "$" + fmtNum(ethers.formatUnits(v, 18), 2); } catch (e) { return "—"; }
  }
  function errHtml(msg) { return '<div class="error-box">Unavailable &mdash; ' + esc(msg) + "</div>"; }
  function deployingHtml() { return '<p class="muted">deploying&hellip; — address not set in config.js yet.</p>'; }
  function setStatus(el, ok, text) {
    if (!el) return;
    el.innerHTML = '<span class="status-dot ' + (ok ? "ok" : "err") + '"></span>' + esc(text);
  }

  // ---- Static address / link wiring (honest placeholders stay visible) ----
  function wireAddress(id, linkId, addr, explorerAddress) {
    var el = $(id);
    if (el) el.textContent = isPlaceholder(addr) ? "deploying…" : addr;
    var link = linkId ? $(linkId) : null;
    if (link) {
      if (isPlaceholder(addr)) { link.hidden = true; }
      else { link.hidden = false; link.href = explorerAddress + addr; }
    }
  }

  function showDeployBanner() {
    var missing = [];
    if (isPlaceholder(BASE.pool)) missing.push("Base pool");
    if (isPlaceholder(BASE.executor)) missing.push("Base executor");
    if (isPlaceholder(UNI.pool)) missing.push("Unichain pool");
    if (isPlaceholder(UNI.executor)) missing.push("Unichain executor");
    if (isPlaceholder(LASNA.reactive)) missing.push("Reactive contract (Lasna)");
    var banner = $("deployBanner");
    if (!banner) return;
    if (missing.length) {
      banner.hidden = false;
      var t = $("deployBannerText");
      if (t) t.textContent = "Still deploying: " + missing.join(", ") + " — address(es) not set in config.js yet. Live panels for those contracts will appear once the deployer fills them in from deployments.json.";
      var pill = $("livePillText");
      if (pill) pill.textContent = "DEPLOYING — PARTIAL DATA";
    } else {
      banner.hidden = true;
    }
  }

  var refreshBtn = $("refreshBtn");
  var refreshing = false;

  async function loadAll() {
    if (refreshing) return;
    refreshing = true;
    if (refreshBtn) { refreshBtn.disabled = true; refreshBtn.textContent = "Refreshing…"; }
    var globalErr = $("globalError");
    if (globalErr) globalErr.innerHTML = "";
    var errors = [];
    var chainOk = { base: false, uni: false, lasna: false };

    if (typeof ethers === "undefined") {
      if (globalErr) globalErr.innerHTML = errHtml("ethers.js failed to load from the CDN. Check your connection and refresh.");
      setStatus($("rpcStatus"), false, "ethers.js failed to load");
      if (refreshBtn) { refreshBtn.disabled = false; refreshBtn.textContent = "Refresh"; }
      refreshing = false;
      return;
    }

    showDeployBanner();
    wireAddress("basePoolAddr", "basePoolLink", BASE.pool, BASE.explorerAddress);
    wireAddress("uniPoolAddr", "uniPoolLink", UNI.pool, UNI.explorerAddress);
    wireAddress("baseExecAddr", "baseExecLink", BASE.executor, BASE.explorerAddress);
    wireAddress("uniExecAddr", "uniExecLink", UNI.executor, UNI.explorerAddress);
    wireAddress("rscAddr", "rscLink", LASNA.reactive, LASNA.explorerAddress);

    var baseProvider = new ethers.JsonRpcProvider(BASE.rpc);
    var uniProvider = new ethers.JsonRpcProvider(UNI.rpc);
    var lasnaProvider = new ethers.JsonRpcProvider(LASNA.rpc);

    var basePrice = null, uniPrice = null;
    var thresholdBps = null, tradeFlash = null;

    // ---- Pool prices (both chains) ----
    if (!isPlaceholder(BASE.pool)) {
      try {
        var basePool = new ethers.Contract(BASE.pool, POOL_ABI, baseProvider);
        basePrice = await basePool.price();
        var bp = $("basePriceValue");
        if (bp) bp.innerHTML = esc(fmtPrice(basePrice)) + '<span class="cur">mUSD / FLASH</span>';
        chainOk.base = true;
        setStatus($("baseStatus"), true, "Live");
      } catch (e) {
        errors.push("Base pool price() failed: " + (e && e.message ? e.message : e));
        var bp2 = $("basePriceValue");
        if (bp2) bp2.innerHTML = '<span class="loading">Unavailable (RPC)</span>';
        setStatus($("baseStatus"), false, "RPC error");
      }
    } else {
      setStatus($("baseStatus"), false, "deploying…");
    }

    if (!isPlaceholder(UNI.pool)) {
      try {
        var uniPool = new ethers.Contract(UNI.pool, POOL_ABI, uniProvider);
        uniPrice = await uniPool.price();
        var up = $("uniPriceValue");
        if (up) up.innerHTML = esc(fmtPrice(uniPrice)) + '<span class="cur">mUSD / FLASH</span>';
        chainOk.uni = true;
        setStatus($("uniStatus"), true, "Live");
      } catch (e) {
        errors.push("Unichain pool price() failed: " + (e && e.message ? e.message : e));
        var up2 = $("uniPriceValue");
        if (up2) up2.innerHTML = '<span class="loading">Unavailable (RPC)</span>';
        setStatus($("uniStatus"), false, "RPC error");
      }
    } else {
      setStatus($("uniStatus"), false, "deploying…");
    }

    // ---- Reactive contract state (Lasna) ----
    var reactive = null;
    if (!isPlaceholder(LASNA.reactive)) {
      reactive = new ethers.Contract(LASNA.reactive, REACTIVE_ABI, lasnaProvider);
      try {
        thresholdBps = await reactive.thresholdBps();
        tradeFlash = await reactive.tradeFlashAmount();
        var totalOpp = await reactive.totalOpportunities();
        var totalCb = await reactive.totalCallbacksRequested();
        var lastBase = await reactive.lastExecutedBasePrice();
        var lastUni = await reactive.lastExecutedUniPrice();
        var lastAt = await reactive.lastExecutedAt();
        var execBase = await reactive.executorOf(BASE.chainId);
        var execUni = await reactive.executorOf(UNI.chainId);
        var seenBase = await reactive.priceOf(BASE.chainId);
        var seenUni = await reactive.priceOf(UNI.chainId);

        var th = $("rscThreshold");
        if (th) th.textContent = fmtNum(Number(thresholdBps) / 100, 2) + "%";
        var ro = $("rscOpportunities");
        if (ro) ro.textContent = String(totalOpp);
        var rc = $("rscCallbacks");
        if (rc) rc.textContent = String(totalCb);
        var lp = $("rscLastPair");
        if (lp) {
          lp.textContent = (lastBase === 0n || lastUni === 0n)
            ? "No round yet"
            : fmtPrice2(lastBase) + " / " + fmtPrice2(lastUni);
        }
        var la = $("rscLastAt");
        if (la) {
          la.textContent = (lastAt === 0n)
            ? "lastExecutedBasePrice / lastExecutedUniPrice — no round executed yet"
            : "Last round at " + new Date(Number(lastAt) * 1000).toLocaleString();
        }
        var rscBody = $("rscBody");
        if (rscBody) {
          var row = function (k, v) { return "<tr><td>" + k + "</td><td>" + v + "</td></tr>"; };
          rscBody.innerHTML = "<table><tbody>" +
            row("Last price seen — Base", seenBase === 0n ? "not seen yet" : esc(fmtPrice2(seenBase))) +
            row("Last price seen — Unichain", seenUni === 0n ? "not seen yet" : esc(fmtPrice2(seenUni))) +
            row("Executor — Base", isPlaceholder(execBase) ? "not set on-chain" : "<span class='mono'>" + esc(execBase) + "</span>") +
            row("Executor — Unichain", isPlaceholder(execUni) ? "not set on-chain" : "<span class='mono'>" + esc(execUni) + "</span>") +
            row("Trade size", esc(fmtUnits(tradeFlash, 18)) + " FLASH / leg") +
            "</tbody></table>" +
            "<p class='small dim' style='margin:10px 0 0'>priceOf / executorOf are the Reactive contract's own stored state on Lasna.</p>";
        }
        chainOk.lasna = true;
        setStatus($("lasnaStatus"), true, "Lasna: live");
      } catch (e) {
        errors.push("Lasna Reactive read failed: " + (e && e.message ? e.message : e));
        var rb = $("rscBody");
        if (rb) rb.innerHTML = errHtml("Lasna Reactive read failed: " + (e && e.message ? e.message : e));
        setStatus($("lasnaStatus"), false, "Lasna: RPC error");
      }
    } else {
      var rb2 = $("rscBody");
      if (rb2) rb2.innerHTML = deployingHtml();
      setStatus($("lasnaStatus"), false, "Lasna: deploying…");
    }

    // ---- Spread + gauge (only from live prices + live threshold) ----
    var thresholdPct = thresholdBps != null ? Number(thresholdBps) / 100 : 2;
    var tv = $("thresholdValue");
    if (tv) tv.textContent = thresholdBps != null ? fmtNum(thresholdPct, 2) + "% (" + String(thresholdBps) + " bps)" : "2% (default — deploying…)";
    var tsv = $("tradeSizeValue");
    if (tsv) tsv.textContent = tradeFlash != null ? fmtUnits(tradeFlash, 18) : "100 (default — deploying…)";
    var marker = $("gaugeMarker");
    var markerLabel = $("gaugeMarkerLabel");
    var markerPct = Math.min((thresholdPct / GAUGE_MAX_PCT) * 100, 100);
    if (marker) marker.style.left = markerPct + "%";
    if (markerLabel) { markerLabel.style.left = markerPct + "%"; markerLabel.textContent = "fire at " + fmtNum(thresholdPct, 2) + "%"; }

    if (basePrice != null && uniPrice != null && basePrice !== 0n && uniPrice !== 0n) {
      var low = basePrice < uniPrice ? basePrice : uniPrice;
      var high = basePrice < uniPrice ? uniPrice : basePrice;
      var cheapName = basePrice < uniPrice ? "Base Sepolia" : "Unichain Sepolia";
      var expName = basePrice < uniPrice ? "Unichain Sepolia" : "Base Sepolia";
      var spreadBps = Number(((high - low) * 10000n) / low);
      var spreadPct = spreadBps / 100;
      var sv = $("spreadValue");
      if (sv) { sv.textContent = fmtNum(spreadPct, 2); sv.classList.toggle("hot", spreadBps >= (thresholdBps != null ? Number(thresholdBps) : 200)); }
      var sl = $("spreadLabel");
      if (sl) {
        sl.textContent = basePrice === uniPrice
          ? "Prices equal — no spread, no arb."
          : "Cheap: " + cheapName + " (" + fmtPrice2(low) + ") · Expensive: " + expName + " (" + fmtPrice2(high) + ")";
      }
      var gf = $("gaugeFill");
      if (gf) gf.style.width = Math.min((spreadPct / GAUGE_MAX_PCT) * 100, 100) + "%";
      var ss = $("spreadState");
      if (ss) {
        if (spreadBps >= (thresholdBps != null ? Number(thresholdBps) : 200)) {
          ss.textContent = "ABOVE THRESHOLD — the Reactive contract should fire (BUY " + cheapName + ", SELL " + expName + ").";
          ss.className = "gauge-state hot";
        } else {
          ss.textContent = "Below threshold — sniper is armed and watching, no fire yet.";
          ss.className = "gauge-state cold";
        }
      }
      var ep = $("expectedProfitValue");
      if (ep) {
        var size = tradeFlash != null ? Number(ethers.formatUnits(tradeFlash, 18)) : 100;
        var profit = size * (Number(ethers.formatUnits(high, 18)) - Number(ethers.formatUnits(low, 18)));
        ep.textContent = "+" + fmtNum(profit, 2) + " mUSD / round (" + fmtNum(size, 0) + " FLASH)";
      }
    } else {
      var sv2 = $("spreadValue");
      if (sv2) sv2.textContent = "—";
      var sl2 = $("spreadLabel");
      if (sl2) sl2.textContent = "Waiting for both prices…";
      var ss2 = $("spreadState");
      if (ss2) { ss2.textContent = "—"; ss2.className = "gauge-state"; }
      var ep2 = $("expectedProfitValue");
      if (ep2) ep2.textContent = "—";
    }

    // ---- Executor stats + combined profit accounting ----
    var execStats = { base: null, uni: null };
    var balances = { base: null, uni: null };

    async function loadExecutor(key, chainCfg, provider, bodyId) {
      var body = $(bodyId);
      if (isPlaceholder(chainCfg.executor)) { if (body) body.innerHTML = deployingHtml(); return null; }
      try {
        var exec = new ethers.Contract(chainCfg.executor, EXECUTOR_ABI, provider);
        var stats = {
          trades: await exec.tradesExecuted(),
          bought: await exec.totalBoughtFlash(),
          sold: await exec.totalSoldFlash(),
          spent: await exec.totalMusdSpent(),
          received: await exec.totalMusdReceived()
        };
        if (body) {
          var row = function (k, v) { return "<tr><td>" + k + "</td><td>" + v + "</td></tr>"; };
          body.innerHTML = "<table><tbody>" +
            row("Legs executed", esc(String(stats.trades))) +
            row("FLASH bought", esc(fmtUnits(stats.bought, 18))) +
            row("FLASH sold", esc(fmtUnits(stats.sold, 18))) +
            row("mUSD spent (buys)", esc(fmtUnits(stats.spent, 18))) +
            row("mUSD received (sells)", esc(fmtUnits(stats.received, 18))) +
            row("Net mUSD (received − spent)", esc(fmtNum(Number(ethers.formatUnits(stats.received, 18)) - Number(ethers.formatUnits(stats.spent, 18)), 2))) +
            "</tbody></table>";
        }
        // Live inventory balances (only if token addresses are set).
        var bal = { flash: null, musd: null };
        try {
          if (!isPlaceholder(chainCfg.flash)) {
            var flashTok = new ethers.Contract(chainCfg.flash, TOKEN_ABI, provider);
            bal.flash = await flashTok.balanceOf(chainCfg.executor);
          }
          if (!isPlaceholder(chainCfg.musd)) {
            var musdTok = new ethers.Contract(chainCfg.musd, TOKEN_ABI, provider);
            bal.musd = await musdTok.balanceOf(chainCfg.executor);
          }
        } catch (e) { errors.push(key + " executor balance read failed: " + (e && e.message ? e.message : e)); }
        balances[key] = bal;
        return stats;
      } catch (e) {
        errors.push(key + " executor read failed: " + (e && e.message ? e.message : e));
        if (body) body.innerHTML = errHtml(key + " executor read failed: " + (e && e.message ? e.message : e));
        return null;
      }
    }

    execStats.base = await loadExecutor("base", BASE, baseProvider, "execBaseBody");
    execStats.uni = await loadExecutor("uni", UNI, uniProvider, "execUniBody");

    var totalTradesEl = $("totalTrades");
    var profitMusdEl = $("totalProfitMusd");
    var profitFlashEl = $("totalProfitFlash");
    if (execStats.base == null && execStats.uni == null) {
      if (totalTradesEl) totalTradesEl.innerHTML = '<span class="loading">deploying…</span>';
      if (profitMusdEl) profitMusdEl.innerHTML = '<span class="loading">deploying…</span>';
      if (profitFlashEl) profitFlashEl.innerHTML = '<span class="loading">deploying…</span>';
    } else {
      var totalTrades = Number(execStats.base ? execStats.base.trades : 0n) + Number(execStats.uni ? execStats.uni.trades : 0n);
      if (totalTradesEl) totalTradesEl.textContent = String(totalTrades);
      // Counter cross-check: received − spent across both executors.
      var counterNet = 0;
      if (execStats.base) counterNet += Number(ethers.formatUnits(execStats.base.received, 18)) - Number(ethers.formatUnits(execStats.base.spent, 18));
      if (execStats.uni) counterNet += Number(ethers.formatUnits(execStats.uni.received, 18)) - Number(ethers.formatUnits(execStats.uni.spent, 18));
      var ps = $("profitState");
      if (ps) ps.textContent = "Counter check: mUSD received − spent = " + (counterNet >= 0 ? "+" : "") + fmtNum(counterNet, 2) + " mUSD";
      // Primary profit: live combined balances minus seed.
      var haveMusdBal = balances.base && balances.base.musd != null && balances.uni && balances.uni.musd != null;
      var haveFlashBal = balances.base && balances.base.flash != null && balances.uni && balances.uni.flash != null;
      if (haveMusdBal) {
        var combinedMusd = Number(ethers.formatUnits(balances.base.musd, 18)) + Number(ethers.formatUnits(balances.uni.musd, 18));
        var profitMusd = combinedMusd - SEED.musd;
        if (profitMusdEl) profitMusdEl.textContent = (profitMusd >= 0 ? "+" : "") + fmtNum(profitMusd, 2) + " mUSD";
        var cm = $("combinedMusd");
        if (cm) cm.textContent = "Combined mUSD balance: " + fmtNum(combinedMusd, 2) + " (seed " + fmtNum(SEED.musd, 0) + ")";
      } else if (profitMusdEl) {
        profitMusdEl.textContent = (counterNet >= 0 ? "+" : "") + fmtNum(counterNet, 2) + " mUSD";
        var cm2 = $("combinedMusd");
        if (cm2) cm2.textContent = "Token balances unavailable — showing counter net (received − spent) instead.";
      }
      if (haveFlashBal) {
        var combinedFlash = Number(ethers.formatUnits(balances.base.flash, 18)) + Number(ethers.formatUnits(balances.uni.flash, 18));
        var deltaFlash = combinedFlash - SEED.flash;
        if (profitFlashEl) profitFlashEl.textContent = (deltaFlash >= 0 ? "+" : "") + fmtNum(deltaFlash, 2) + " FLASH";
        var cf = $("combinedFlash");
        if (cf) cf.textContent = "Combined FLASH balance: " + fmtNum(combinedFlash, 2) + " (seed " + fmtNum(SEED.flash, 0) + ") · should stay ~0";
      } else if (profitFlashEl) {
        var bought = 0, sold = 0;
        if (execStats.base) { bought += Number(ethers.formatUnits(execStats.base.bought, 18)); sold += Number(ethers.formatUnits(execStats.base.sold, 18)); }
        if (execStats.uni) { bought += Number(ethers.formatUnits(execStats.uni.bought, 18)); sold += Number(ethers.formatUnits(execStats.uni.sold, 18)); }
        profitFlashEl.textContent = (bought - sold >= 0 ? "+" : "") + fmtNum(bought - sold, 2) + " FLASH";
        var cf2 = $("combinedFlash");
        if (cf2) cf2.textContent = "Token balances unavailable — showing counter net (bought − sold) instead.";
      }
    }

    // ---- Bounded log queries (last LOG_WINDOW blocks) ----
    // Public RPCs cap eth_getLogs at a 200-block range, so query in
    // 150-block chunks (same pattern as scripts/deploy.js queryChunked).
    async function boundedRange(provider) {
      var latest = await provider.getBlockNumber();
      return { from: Math.max(0, latest - LOG_WINDOW), to: latest };
    }
    async function queryChunked(contract, filter, from, to) {
      var out = [];
      for (var f = from; f <= to; f += 150) {
        var t = Math.min(to, f + 149);
        var evs = await contract.queryFilter(filter, f, t);
        out = out.concat(evs);
      }
      return out;
    }

    // Executed legs from both executors.
    var roundsBody = $("roundsBody");
    var allLegs = [];
    async function loadLegs(key, chainCfg, provider) {
      if (isPlaceholder(chainCfg.executor)) return;
      try {
        var exec = new ethers.Contract(chainCfg.executor, EXECUTOR_ABI, provider);
        var range = await boundedRange(provider);
        var evs = await queryChunked(exec, exec.filters.Executed, range.from, range.to);
        evs.forEach(function (ev) {
          allLegs.push({ key: key, chainCfg: chainCfg, ev: ev });
        });
      } catch (e) {
        errors.push(key + " Executed log query failed: " + (e && e.message ? e.message : e));
      }
    }
    await loadLegs("base", BASE, baseProvider);
    await loadLegs("uni", UNI, uniProvider);
    if (roundsBody) {
      if (isPlaceholder(BASE.executor) && isPlaceholder(UNI.executor)) {
        roundsBody.innerHTML = deployingHtml();
      } else if (!allLegs.length) {
        roundsBody.innerHTML = '<p class="muted">No Executed legs in the last ' + LOG_WINDOW + ' blocks yet. Set a pool price above the threshold and the sniper will fire.</p>';
      } else {
        allLegs.sort(function (a, b) { return b.ev.blockNumber - a.ev.blockNumber; });
        var rows = "";
        allLegs.slice(0, 12).forEach(function (item) {
          var ev = item.ev, a = ev.args;
          var dir = Number(a.direction) === 0 ? "BUY" : "SELL";
          var chainName = item.key === "base" ? "Base Sepolia" : "Unichain Sepolia";
          rows += "<tr><td>" + esc(chainName) + "<br><span class='dim small'>Block " + esc(String(ev.blockNumber)) + "</span></td>" +
            "<td><strong class='" + (dir === "BUY" ? "ok" : "") + "'>" + dir + "</strong></td>" +
            "<td>" + esc(fmtUnits(a.amountIn, 18)) + "</td><td>" + esc(fmtUnits(a.amountOut, 18)) + "</td>" +
            "<td>" + esc(fmtPrice2(a.price)) + "</td>" +
            "<td><a class='mono' href='" + esc(item.chainCfg.explorerTx + ev.transactionHash) + "' target='_blank' rel='noopener'>" + esc(shortAddr(ev.transactionHash)) + "</a></td></tr>";
        });
        roundsBody.innerHTML = "<table><thead><tr><th>Chain / block</th><th>Leg</th><th>Amount in</th><th>Amount out</th><th>Price</th><th>Tx</th></tr></thead><tbody>" + rows + "</tbody></table>" +
          "<p class='small dim' style='margin:10px 0 0'>" + allLegs.length + " leg(s) in the last " + LOG_WINDOW + " blocks. BUY legs spend mUSD for FLASH; SELL legs spend FLASH for mUSD.</p>";
      }
    }

    // ArbOpportunity + PriceSeen on Lasna.
    async function loadLasnaEvents() {
      var oppBody = $("opportunitiesBody");
      var seenBody = $("priceSeenBody");
      if (!reactive) {
        if (oppBody) oppBody.innerHTML = deployingHtml();
        if (seenBody) seenBody.innerHTML = deployingHtml();
        return;
      }
      try {
        var range = await boundedRange(lasnaProvider);
        var opps = await queryChunked(reactive, reactive.filters.ArbOpportunity, range.from, range.to);
        if (oppBody) {
          if (!opps.length) {
            oppBody.innerHTML = '<p class="muted">No ArbOpportunity events in the last ' + LOG_WINDOW + ' Lasna blocks yet.</p>';
          } else {
            var oRows = "";
            opps.slice().reverse().slice(0, 10).forEach(function (ev) {
              var a = ev.args;
              var cheap = Number(a.cheapChainId) === 84532 ? "Base" : "Unichain";
              var exp = Number(a.expensiveChainId) === 84532 ? "Base" : "Unichain";
              var expProfit = Number(ethers.formatUnits(a.sellAmountFlash, 18)) *
                (Number(ethers.formatUnits(a.expensivePrice, 18)) - Number(ethers.formatUnits(a.cheapPrice, 18)));
              oRows += "<tr><td>Block " + esc(String(ev.blockNumber)) + "<br><a class='mono' href='" + esc(LASNA.explorerTx + ev.transactionHash) + "' target='_blank' rel='noopener'>" + esc(shortAddr(ev.transactionHash)) + "</a></td>" +
                "<td>BUY " + esc(cheap) + " " + esc(fmtPrice2(a.cheapPrice)) + "<br>SELL " + esc(exp) + " " + esc(fmtPrice2(a.expensivePrice)) + "</td>" +
                "<td>" + esc(fmtNum(Number(a.spreadBps) / 100, 2)) + "%</td>" +
                "<td>+" + esc(fmtNum(expProfit, 2)) + " mUSD</td></tr>";
            });
            oppBody.innerHTML = "<table><thead><tr><th>Block / Lasna tx</th><th>Legs</th><th>Spread</th><th>Expected profit</th></tr></thead><tbody>" + oRows + "</tbody></table>";
          }
        }
      } catch (e) {
        errors.push("ArbOpportunity log query failed: " + (e && e.message ? e.message : e));
        if (oppBody) oppBody.innerHTML = '<p class="muted">History unavailable (RPC): ' + esc(e && e.message ? e.message : e) + "</p>";
      }
      try {
        var range2 = await boundedRange(lasnaProvider);
        var seen = await queryChunked(reactive, reactive.filters.PriceSeen, range2.from, range2.to);
        if (seenBody) {
          if (!seen.length) {
            seenBody.innerHTML = '<p class="muted">No PriceSeen events in the last ' + LOG_WINDOW + ' Lasna blocks yet.</p>';
          } else {
            var sRows = "";
            seen.slice().reverse().slice(0, 10).forEach(function (ev) {
              var a = ev.args;
              var chainName = Number(a.chainId) === 84532 ? "Base Sepolia" : "Unichain Sepolia";
              var originTx = "0x" + BigInt(a.txHash).toString(16).padStart(64, "0");
              var originExplorer = Number(a.chainId) === 84532 ? BASE.explorerTx : UNI.explorerTx;
              sRows += "<tr><td>" + esc(chainName) + "<br><span class='dim small'>Block " + esc(String(ev.blockNumber)) + "</span></td>" +
                "<td>" + esc(fmtPrice2(a.price)) + "</td>" +
                "<td><a class='mono' href='" + esc(originExplorer + originTx) + "' target='_blank' rel='noopener'>origin tx</a></td></tr>";
            });
            seenBody.innerHTML = "<table><thead><tr><th>Chain / block</th><th>Price</th><th>Origin tx</th></tr></thead><tbody>" + sRows + "</tbody></table>";
          }
        }
      } catch (e) {
        errors.push("PriceSeen log query failed: " + (e && e.message ? e.message : e));
        if (seenBody) seenBody.innerHTML = '<p class="muted">History unavailable (RPC): ' + esc(e && e.message ? e.message : e) + "</p>";
      }
    }
    await loadLasnaEvents();

    // ---- Overall status ----
    var okCount = (chainOk.base ? 1 : 0) + (chainOk.uni ? 1 : 0) + (chainOk.lasna ? 1 : 0);
    var rpcEl = $("rpcStatus");
    if (rpcEl) {
      if (okCount === 3) rpcEl.innerHTML = '<span class="status-dot ok"></span>Live — Base + Unichain + Lasna reachable';
      else if (okCount > 0) rpcEl.innerHTML = '<span class="status-dot err"></span>Partial — ' + okCount + '/3 chains live';
      else if (isPlaceholder(BASE.pool) && isPlaceholder(UNI.pool) && isPlaceholder(LASNA.reactive)) rpcEl.innerHTML = '<span class="status-dot"></span>Deploying — no contract addresses set yet';
      else rpcEl.innerHTML = '<span class="status-dot err"></span>RPC unreachable';
    }
    if (errors.length && globalErr) globalErr.innerHTML = errHtml(errors.join(" | "));
    var lu = $("lastUpdated");
    if (lu) lu.textContent = "Last updated: " + new Date().toLocaleString();
    if (refreshBtn) { refreshBtn.disabled = false; refreshBtn.textContent = "Refresh"; }
    refreshing = false;
  }

  if (refreshBtn) refreshBtn.addEventListener("click", loadAll);
  loadAll();
  if (REFRESH_MS > 0) setInterval(loadAll, REFRESH_MS);
})();
