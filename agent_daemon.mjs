#!/usr/bin/env node
/**
 * GeckoSentinel Autonomous Solana Agent Daemon (Observe -> Verify -> Decide -> Act -> Audit)
 * Grounded 100% in live CoinGecko Onchain API + live Solana Mainnet-Beta JSON-RPC.
 * Zero runtime dependencies (Node.js 18+).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const API_KEY = process.env.COINGECKO_API_KEY || "";
const API_BASE = API_KEY
  ? "https://pro-api.coingecko.com/api/v3/onchain"
  : "https://api.geckoterminal.com/api/v2";
const SOLANA_RPC =
  process.env.SOLANA_RPC_URL || "https://solana-rpc.publicnode.com";
const ALERT_WEBHOOK_URL = process.env.ALERT_WEBHOOK_URL || "";

const HEADERS = {
  accept: "application/json",
  "user-agent": "geckosentinel-agent/1.0",
  ...(API_KEY ? { "x-cg-pro-api-key": API_KEY } : {}),
};

export const DEFAULT_POLICY = {
  startingCashUsd: 10_000,
  tradeClipUsd: 1_000,
  maxOpenPositions: 4,
  minLiquidityUsd: 150_000,
  minBuySharePct: 50,
  maxVolToLiq: 15,
  minAgeHours: 24,
  stopLossPct: -10,
  takeProfitPct: 22,
  requireRenouncedAuthorities: true,
};

async function fetchJson(endpoint, retries = 3) {
  let lastErr;
  for (let attempt = 0; attempt < retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 9000);
    try {
      const res = await fetch(`${API_BASE}${endpoint}`, { headers: HEADERS, signal: ctrl.signal });
      if ((res.status === 429 || res.status >= 500) && attempt < retries - 1) {
        const retryAfter = Number(res.headers.get("retry-after")) || (attempt + 1) * 3;
        await new Promise((r) => setTimeout(r, Math.min(retryAfter, 10) * 1000));
        continue;
      }
      if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (attempt < retries - 1) {
        await new Promise((r) => setTimeout(r, (attempt + 1) * 2500));
      }
    } finally {
      clearTimeout(t);
    }
  }
  throw lastErr || new Error("CoinGecko fetch failed");
}

async function solanaRpc(method, params = []) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 7000);
  try {
    const res = await fetch(SOLANA_RPC, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    const j = await res.json();
    if (j.error) throw new Error(j.error.message || "RPC error");
    return j.result;
  } finally {
    clearTimeout(t);
  }
}

export function normalizeObservation(item) {
  const a = item?.attributes || item || {};
  const tx = a.transactions?.h24 || {};
  const liq = parseFloat(a.reserve_in_usd ?? a.liquidityUsd) || 0;
  const vol = parseFloat(a.volume_usd?.h24 ?? a.volume24hUsd) || 0;
  const buys = Number(tx.buys ?? a.buys24h) || 0;
  const sells = Number(tx.sells ?? a.sells24h) || 0;
  const ageHours = a.pool_created_at
    ? Math.max(0.1, (Date.now() - Date.parse(a.pool_created_at)) / 3_600_000)
    : Number(a.ageHours || 120);
  const baseMint = (item?.relationships?.base_token?.data?.id || a.baseMint || "").replace(/^solana_/, "");

  return {
    poolId: item?.id || `solana_${a.address || "demo"}`,
    poolAddress: a.address || item?.id || "",
    name: a.name || "UNKNOWN / SOL",
    symbol: (a.name || "UNKNOWN").split("/")[0].trim(),
    dex: (item?.relationships?.dex?.data?.id || a.dex || "SOLANA").toUpperCase(),
    baseMint,
    priceUsd: parseFloat(a.base_token_price_usd ?? a.priceUsd) || 0,
    liquidityUsd: liq,
    volume24hUsd: vol,
    volToLiq: liq > 0 ? Number((vol / liq).toFixed(2)) : 99,
    change24h: parseFloat(a.price_change_percentage?.h24 ?? a.change24h) || 0,
    buySharePct: buys + sells > 0 ? Number(((buys / (buys + sells)) * 100).toFixed(1)) : 50,
    totalTrades24h: buys + sells,
    ageHours: Number(ageHours.toFixed(1)),
  };
}

export class GeckoSentinelAgent {
  constructor(policy = {}) {
    this.policy = { ...DEFAULT_POLICY, ...policy };
    this.cashUsd = this.policy.startingCashUsd;
    this.positions = new Map(); // poolAddress -> position
    this.decisions = [];
    this.cycleCount = 0;
    this.lastSlot = null;
    this.latestObservations = [];
  }

  /**
   * Executes one full autonomous Observe -> Verify -> Decide -> Act cycle.
   */
  async runCycle() {
    this.cycleCount += 1;
    const cycleId = this.cycleCount;
    const timestamp = new Date().toISOString();

    const [trendRes, slotRes] = await Promise.all([
      fetchJson("/networks/solana/trending_pools?page=1"),
      solanaRpc("getSlot").catch(() => null),
    ]);
    this.lastSlot = slotRes;
    const pools = (trendRes?.data || []).map(normalizeObservation);
    this.latestObservations = pools;

    const actions = [];

    // 1. Mark-to-market & autonomous Stop-Loss / Take-Profit enforcement on open positions
    for (const [addr, pos] of this.positions.entries()) {
      const live = pools.find((p) => p.poolAddress === addr);
      if (!live || live.priceUsd <= 0) continue;
      pos.currentPriceUsd = live.priceUsd;
      pos.pnlPct = Number((((live.priceUsd - pos.entryPriceUsd) / pos.entryPriceUsd) * 100).toFixed(2));
      pos.marketValueUsd = Number((pos.qty * live.priceUsd).toFixed(2));

      if (pos.pnlPct <= this.policy.stopLossPct || pos.pnlPct >= this.policy.takeProfitPct) {
        const exitReason =
          pos.pnlPct <= this.policy.stopLossPct ? "AUTO_STOP_LOSS" : "AUTO_TAKE_PROFIT";
        this.cashUsd = Number((this.cashUsd + pos.marketValueUsd).toFixed(2));
        this.positions.delete(addr);
        const rec = {
          cycleId,
          timestamp,
          action: "SELL_CLOSE",
          reason: exitReason,
          symbol: pos.symbol,
          poolAddress: addr,
          receipt: {
            coingeckoPoolId: live.poolId,
            solanaSlot: this.lastSlot,
            entryPriceUsd: pos.entryPriceUsd,
            exitPriceUsd: live.priceUsd,
            realizedPnlPct: pos.pnlPct,
          },
        };
        this.decisions.push(rec);
        actions.push(rec);
      }
    }

    // 2. Evaluate candidate pools against strict grounded policy + live Solana RPC mint audit
    const candidates = pools
      .filter((p) => !this.positions.has(p.poolAddress))
      .sort((a, b) => b.buySharePct - a.buySharePct);

    for (const p of candidates) {
      const failures = [];
      if (p.liquidityUsd < this.policy.minLiquidityUsd) {
        failures.push(`Liquidity $${Math.round(p.liquidityUsd).toLocaleString()} < $${this.policy.minLiquidityUsd.toLocaleString()}`);
      }
      if (p.buySharePct < this.policy.minBuySharePct) {
        failures.push(`Buy share ${p.buySharePct}% < ${this.policy.minBuySharePct}%`);
      }
      if (p.volToLiq > this.policy.maxVolToLiq) {
        failures.push(`Wash-churn Vol/Liq ${p.volToLiq}x > ${this.policy.maxVolToLiq}x`);
      }
      if (p.ageHours < this.policy.minAgeHours) {
        failures.push(`Pool age ${p.ageHours}h < ${this.policy.minAgeHours}h`);
      }

      if (failures.length > 0) {
        const rej = {
          cycleId,
          timestamp,
          action: "SKIP_REJECT",
          symbol: p.symbol,
          poolAddress: p.poolAddress,
          reasons: failures,
          receipt: {
            coingeckoPoolId: p.poolId,
            solanaSlot: this.lastSlot,
            liquidityUsd: Math.round(p.liquidityUsd),
            volToLiq: p.volToLiq,
            buySharePct: p.buySharePct,
          },
        };
        this.decisions.push(rej);
        continue;
      }

      if (this.positions.size >= this.policy.maxOpenPositions || this.cashUsd < this.policy.tradeClipUsd) {
        continue;
      }

      // Live Solana Mainnet-Beta JSON-RPC verification BEFORE autonomous paper-buy
      let mintRenounced = true;
      let freezeRenounced = true;
      let rpcVerified = false;
      if (p.baseMint && p.baseMint.length >= 32) {
        try {
          const acct = await solanaRpc("getAccountInfo", [p.baseMint, { encoding: "jsonParsed" }]);
          const info = acct?.value?.data?.parsed?.info;
          if (info) {
            rpcVerified = true;
            mintRenounced = !info.mintAuthority;
            freezeRenounced = !info.freezeAuthority;
          }
        } catch {
          rpcVerified = false;
        }
      }

      if (this.policy.requireRenouncedAuthorities && rpcVerified && (!mintRenounced || !freezeRenounced)) {
        const blk = {
          cycleId,
          timestamp,
          action: "BLOCK_SOLANA_AUTH",
          symbol: p.symbol,
          poolAddress: p.poolAddress,
          reasons: [
            !mintRenounced ? "Active Solana Mint Authority" : null,
            !freezeRenounced ? "Active Solana Freeze Authority" : null,
          ].filter(Boolean),
          receipt: { coingeckoPoolId: p.poolId, solanaSlot: this.lastSlot, baseMint: p.baseMint },
        };
        this.decisions.push(blk);
        actions.push(blk);
        continue;
      }

      if (p.priceUsd <= 0) continue;
      const clip = Math.min(this.policy.tradeClipUsd, this.cashUsd);
      this.cashUsd = Number((this.cashUsd - clip).toFixed(2));
      const qty = clip / p.priceUsd;
      const pos = {
        symbol: p.symbol,
        name: p.name,
        poolAddress: p.poolAddress,
        baseMint: p.baseMint,
        entryPriceUsd: p.priceUsd,
        currentPriceUsd: p.priceUsd,
        qty,
        costUsd: clip,
        marketValueUsd: clip,
        pnlPct: 0,
        openedAt: timestamp,
      };
      this.positions.set(p.poolAddress, pos);
      const buyRec = {
        cycleId,
        timestamp,
        action: "PAPER_BUY",
        symbol: p.symbol,
        poolAddress: p.poolAddress,
        allocatedUsd: clip,
        receipt: {
          coingeckoPoolId: p.poolId,
          solanaSlot: this.lastSlot,
          entryPriceUsd: p.priceUsd,
          liquidityUsd: Math.round(p.liquidityUsd),
          volToLiq: p.volToLiq,
          buySharePct: p.buySharePct,
          solanaRpcVerified: rpcVerified,
          mintRenounced,
          freezeRenounced,
        },
      };
      this.decisions.push(buyRec);
      actions.push(buyRec);
    }

    const summary = this.getStatus();
    if (ALERT_WEBHOOK_URL && actions.length > 0) {
      await fetch(ALERT_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          content: `[GeckoSentinel Cycle #${cycleId}] ${actions.map((a) => `${a.action} ${a.symbol}`).join(" | ")} | Vault Equity: $${summary.totalEquityUsd}`,
        }),
      }).catch(() => {});
    }

    return { cycleId, timestamp, observedPools: pools.length, actions, summary };
  }

  /**
   * Zero-hallucination grounded Q&A responder backed strictly by latest CoinGecko + Solana RPC state.
   */
  answerGroundedQuestion(question) {
    const q = String(question || "").toLowerCase();
    const status = this.getStatus();

    if (q.includes("portfolio") || q.includes("pnl") || q.includes("equity") || q.includes("holding")) {
      const posLines = status.openPositions.length
        ? status.openPositions
            .map((p) => `${p.symbol} ($${p.marketValueUsd}, PnL ${p.pnlPct >= 0 ? "+" : ""}${p.pnlPct}%)`)
            .join("; ")
        : "No open paper positions yet.";
      return {
        answer: `Vault Equity is $${status.totalEquityUsd.toLocaleString()} (Cash: $${status.cashUsd.toLocaleString()}, Open Positions: ${status.openPositions.length}). Holdings: ${posLines}`,
        groundedIn: { solanaSlot: this.lastSlot, cyclesCompleted: this.cycleCount, source: "CoinGecko Onchain API + Paper Vault" },
      };
    }

    if (q.includes("reject") || q.includes("block") || q.includes("why")) {
      const rejects = this.decisions.filter((d) => d.action === "SKIP_REJECT" || d.action === "BLOCK_SOLANA_AUTH").slice(-4);
      const text = rejects.length
        ? rejects.map((r) => `${r.symbol}: ${r.reasons.join(", ")}`).join(" | ")
        : "No pools have been rejected yet.";
      return {
        answer: `Latest grounded rejections (${rejects.length} shown): ${text}`,
        groundedIn: { solanaSlot: this.lastSlot, policy: this.policy },
      };
    }

    const topSafe = this.latestObservations
      .filter((p) => p.liquidityUsd >= this.policy.minLiquidityUsd && p.volToLiq <= this.policy.maxVolToLiq)
      .slice(0, 3);
    return {
      answer: topSafe.length
        ? `Top grounded Solana pools passing liquidity ($${this.policy.minLiquidityUsd.toLocaleString()}+) & wash-trade (<=${this.policy.maxVolToLiq}x) guardrails right now: ${topSafe.map((p) => `${p.symbol} (Liq $${Math.round(p.liquidityUsd).toLocaleString()}, BuyShare ${p.buySharePct}%, Vol/Liq ${p.volToLiq}x)`).join("; ")}.`
        : "No observed pools currently satisfy all strict agent guardrails.",
      groundedIn: { solanaSlot: this.lastSlot, observedPools: this.latestObservations.length, source: "CoinGecko Onchain API" },
    };
  }

  getStatus() {
    const openPositions = [...this.positions.values()];
    const investedUsd = openPositions.reduce((s, p) => s + p.marketValueUsd, 0);
    const totalEquityUsd = Number((this.cashUsd + investedUsd).toFixed(2));
    return {
      cycleCount: this.cycleCount,
      solanaSlot: this.lastSlot,
      cashUsd: this.cashUsd,
      investedUsd: Number(investedUsd.toFixed(2)),
      totalEquityUsd,
      totalReturnPct: Number((((totalEquityUsd - this.policy.startingCashUsd) / this.policy.startingCashUsd) * 100).toFixed(2)),
      openPositions,
      totalDecisionsLogged: this.decisions.length,
    };
  }
}

// CLI execution when run directly
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = Object.fromEntries(
    process.argv.slice(2).map((a) => {
      const [k, v] = a.replace(/^--/, "").split("=");
      return [k, v ?? "true"];
    })
  );
  const cycles = Math.max(1, Number(args.cycles || 1));
  const intervalSec = Math.max(5, Number(args.interval || 15));
  const agent = new GeckoSentinelAgent();

  (async () => {
    for (let i = 0; i < cycles; i++) {
      const res = await agent.runCycle();
      fs.appendFileSync(
        path.resolve("agent_decisions.jsonl"),
        JSON.stringify({ cycleId: res.cycleId, timestamp: res.timestamp, actions: res.actions, summary: res.summary }) + "\n"
      );
      console.log(
        `[GeckoSentinel Cycle #${res.cycleId}] Slot=${res.summary.solanaSlot} | Observed=${res.observedPools} | Actions=${res.actions.length} | Equity=$${res.summary.totalEquityUsd}`
      );
      if (i < cycles - 1) await new Promise((r) => setTimeout(r, intervalSec * 1000));
    }
  })().catch((err) => {
    console.error("GeckoSentinel Daemon Error:", err.message);
    process.exit(1);
  });
}
