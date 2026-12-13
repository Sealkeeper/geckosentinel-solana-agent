# GeckoSentinel — Autonomous Goal-Driven Solana Watchtower & Grounded AI Agent

[![Live API & Engine CI](https://github.com/Sealkeeper/geckosentinel-solana-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/Sealkeeper/geckosentinel-solana-agent/actions/workflows/ci.yml)

> **Superteam × CoinGecko `Long Tail` Solana Hackathon — AI Agents Track**
> **Live Autonomous Mission Control**: **[https://sealkeeper.github.io/geckosentinel-solana-agent/](https://sealkeeper.github.io/geckosentinel-solana-agent/)**
> **Video Demo (31s Narrated Walkthrough)**: **[https://youtu.be/e8v6ZHYk5Jo](https://youtu.be/e8v6ZHYk5Jo)** ([Backup HD Web Player](https://sealkeeper.github.io/geckosentinel-solana-agent/demo.html))
> **Data Attribution**: Live Solana DEX pools & prices powered by **[CoinGecko API](https://www.coingecko.com/en/api)** & GeckoTerminal.

![GeckoSentinel Live Autonomous Loop](docs/sentinel-mission.png)

---

## Why GeckoSentinel Stands Out in the AI Agents Track

Most crypto "AI Agents" are stateless chatbots that hallucinate numbers or require manual clicking. **GeckoSentinel** is a genuinely autonomous, deterministic **Observe → Verify → Decide → Act → Audit** Solana agent that runs reliably on its own (both in a headless 24/7 Node.js daemon and in the live web Mission Control):

1. **Runs Reliably on Its Own**: Every 30 seconds (configurable), GeckoSentinel autonomously scans live Solana pools via CoinGecko, verifies SPL token authorities on Solana Mainnet, opens paper-trade positions into pools that pass every guardrail, marks positions to market, enforces automatic `-10%` Stop-Loss / `+22%` Take-Profit exits, and pushes live alerts to Discord / Slack / Feishu Webhooks.
2. **100% Grounded in Real Data (Zero Hallucination)**: Every `PAPER_BUY`, `SELL_CLOSE`, `SKIP_REJECT`, and `BLOCK_SOLANA_AUTH` writes an append-only **Data Grounding Receipt** (`coingeckoPoolId`, `solanaSlot`, `liquidityUsd`, `volToLiq`, `buySharePct`, `mintRenounced`). Its interactive Q&A Console answers user questions strictly from live observed state with explicit slot & source citations.

---

## System Architecture

```mermaid
flowchart LR
  T["30s Autonomous Timer (Web UI or 24/7 Node Daemon)"] --> OBS["1. Observe: CoinGecko Onchain API (429 Backoff)"]
  OBS --> VER["2. Verify: Solana Mainnet RPC (getSlot + SPL Mint/Freeze)"]
  VER --> DEC["3. Decide: Deterministic Policy Gate (Liq / Vol-Liq / BuyShare)"]
  DEC --> ACT["4. Act: $10K Paper Vault (Auto SL/TP) + Discord/Slack/Feishu Webhook"]
  ACT --> AUD["5. Audit: Append-Only Grounded Receipts + Cited Q&A Console"]
```

---

## How CoinGecko API is Used

GeckoSentinel consumes the **CoinGecko Onchain API** (`https://pro-api.coingecko.com/api/v3/onchain` via optional `COINGECKO_API_KEY`, with automatic zero-config fallback to public **GeckoTerminal v2 API** `https://api.geckoterminal.com/api/v2`):
- `GET /networks/solana/trending_pools?page=1` — Streams live Solana DEX prices, USD reserves, 24h volume turnover (`Vol/Liq`), buy/sell swap ratios, and pool ages on every autonomous cycle to drive entry evaluation and live mark-to-market Stop-Loss / Take-Profit enforcement.

All views attribute **[CoinGecko API](https://www.coingecko.com/en/api)** per the official CoinGecko Attribution Guide.

---

## How Solana is Used

GeckoSentinel integrates directly with **Solana Mainnet-Beta JSON-RPC** (`https://solana-rpc.publicnode.com` / `https://api.mainnet-beta.solana.com`):
1. **`getSlot`**: Stamps every autonomous cycle and grounding receipt with the exact live Solana Mainnet slot.
2. **`getAccountInfo` (`encoding: "jsonParsed"`)**: Before the agent commits capital to any candidate pool, it inspects the base SPL token mint on-chain and automatically emits **`BLOCK_SOLANA_AUTH`** if either `mintAuthority` or `freezeAuthority` is still active.
3. **Jupiter Safe Route**: Every open paper position includes a direct `jup.ag/swap/USDC-{baseMint}` route link once on-chain checks pass.

---

## Product Screenshots

### 1. Live Autonomous Loop, Paper-Trade Vault & Grounded Decision Receipts
![GeckoSentinel Mission Control](docs/sentinel-mission.png)

### 2. Zero-Hallucination Grounded Agent Q&A Console (Cited to Live Solana Slot & CoinGecko Pool IDs)
![GeckoSentinel Grounded Console](docs/sentinel-qa.png)

---

## Local Setup & Quick Start (Zero Dependencies, Node.js 18+)

```bash
git clone https://github.com/Sealkeeper/geckosentinel-solana-agent.git
cd geckosentinel-solana-agent
cp .env.example .env

# Run automated live autonomous cycle + grounded Q&A verification
npm test

# Run 1 autonomous cycle from CLI (writes append-only agent_decisions.jsonl)
npm run run-once

# Run continuous autonomous watchtower daemon (5 cycles, 20s interval)
npm run watch
```

---

## Hackathon Build Scope
Built from scratch in December 2026 specifically for the **Superteam × CoinGecko Long Tail Solana Hackathon (AI Agents Track)**.

## License
MIT
