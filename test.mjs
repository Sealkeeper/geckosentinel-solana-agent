import assert from "node:assert/strict";
import { GeckoSentinelAgent } from "./agent_daemon.mjs";

async function main() {
  console.log("1) Live Autonomous Cycle test (CoinGecko Onchain API + Solana Mainnet RPC)...");
  const agent = new GeckoSentinelAgent({
    startingCashUsd: 10_000,
    tradeClipUsd: 1_000,
    maxOpenPositions: 3,
    minLiquidityUsd: 100_000,
    minBuySharePct: 48,
    maxVolToLiq: 15,
    minAgeHours: 12,
  });

  const cycle1 = await agent.runCycle();
  console.log(`   Cycle #1 observed=${cycle1.observedPools}, slot=${cycle1.summary.solanaSlot}, actions=${cycle1.actions.length}, openPositions=${cycle1.summary.openPositions.length}, equity=$${cycle1.summary.totalEquityUsd}`);
  assert.ok(cycle1.observedPools >= 10, "Expected >=10 live Solana pools observed");
  assert.ok(cycle1.summary.solanaSlot > 100_000_000, "Expected live Solana slot");
  assert.ok(cycle1.summary.totalDecisionsLogged >= 10, "Expected grounded decision receipts logged");

  console.log("2) Zero-hallucination grounded Q&A verification...");
  const q1 = agent.answerGroundedQuestion("Summarize my portfolio holdings and PnL");
  const q2 = agent.answerGroundedQuestion("Why did you reject recent pools?");
  console.log("   Q1:", q1.answer);
  console.log("   Q2:", q2.answer.slice(0, 140) + "...");
  assert.ok(q1.answer.includes("Vault Equity"), "Expected grounded portfolio answer");
  assert.ok(q1.groundedIn.solanaSlot > 0, "Expected live Solana slot citation in grounding receipt");

  console.log("\nALL GECKOSENTINEL AUTONOMOUS AGENT TESTS PASSED.");
}

main().catch((err) => {
  console.error("GECKOSENTINEL TEST FAILED:", err);
  process.exit(1);
});
