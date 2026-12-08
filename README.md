<div align="center">

# CallMind

**A fashion store you shop by talking. Ask for an outfit out loud; the screen follows the conversation.**

[![Live demo](https://img.shields.io/badge/demo-live-2e9e5b)](https://callmind.khang-nguyenminh2k4.workers.dev)
[![CI](https://github.com/ZhangNguyen/CallMind/actions/workflows/ci.yml/badge.svg)](https://github.com/ZhangNguyen/CallMind/actions/workflows/ci.yml)
![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)
![React](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)

[Live demo](https://callmind.khang-nguyenminh2k4.workers.dev) · [Measurement log](docs/cv-metrics.md) · [Voice tuning notes](docs/voice-tuning.md)

<a href="docs/demo/callmind-demo.mp4"><img src="docs/demo/callmind-demo.jpg" alt="CallMind demo video: a customer shops for an outfit by voice" width="100%"></a>

**[▶ Watch the demo (6 min, with sound)](docs/demo/callmind-demo.mp4)**

<sub>Press "Try a call" → ask for an outfit → pick a piece and a size → add it to the bag → check out, all by voice.</sub>

</div>

> Prototype with 6,200 products built from the public H&M dataset. Prices are display-only USD values; orders are not shipped or charged.

## What it is

CallMind is a voice-first shop. You press call and talk to a stylist in plain English: *"I need something for work"*, *"show me the shirt in outfit 2"*, *"medium, and put it in my bag"*. The stylist searches, opens products, changes colours, checks stock, builds outfits, fills the bag and places the order, and every step appears on screen as it happens. You can interrupt it, tap the screen instead, or type.

Outfits are not hand-written rules or a free-form LLM guess. Candidates come from a **co-purchase graph** of what real H&M customers bought together, and a small classifier model (**Jev**) only chooses among them.

## Why it is needed

- **Online shops are built for browsing, not asking.** "Something for a weekend lunch, under $100" turns into filters, tabs and scrolling.
- **Voice assistants that only talk lose the customer.** Without the screen following along, nobody remembers which of four shirts was "the second one".
- **LLM outfit suggestions are often unwearable.** A model asked for "an outfit" freely invents items, or pairs pieces nobody would wear together.
- **Rules do not scale to thousands of items.** Hand-written colour and style rules break on the first catalogue change.

CallMind lets the voice model hold the conversation, lets **code** own the screen, the bag and the stock, and lets **purchase data** decide what goes together.

## Key results

| Metric | Result |
|---|---|
| Outfit wearability, blind LLM judge (1–5, 80 frozen held-out bases, 2 runs) | **4.13** [4.08, 4.19] (previous recommender A1: 4.13, defects 23.9%, on a 20× smaller catalogue, not paired) |
| Outfits with a defect (same judge) | 25.0% [20.6, 29.2] |
| Outfit build time, cold (20 random bases, local dev server) | median **3.5 s** / p90 4.2 s |
| Outfit build time, cached (same run) | median **29 ms** |
| Jev cost per outfit request (text; excludes the style step) | about **$0.0011** |
| Voice navigation, typed turns, headless browser, local dev (gpt-realtime-2.1) | 65 pass / 0 fail / 2 skipped of 67 measured turns; follow-up fixes 12/12 |
| Worker outfit pipeline vs the Python reference | **50/50** byte-identical model requests |
| Tests | 302 (Vitest, on the Workers runtime) |

How each number was measured, with dates: [`docs/cv-metrics.md`](docs/cv-metrics.md). The judge is `gpt-6.2-sol`; the 80 held-out bases and pass floors were frozen before the run, and its two runs agree with each other (κ 0.81). Latency and voice numbers were measured on the local dev server, not on the deployment.

## Architecture

```mermaid
flowchart LR
  U[Customer: voice, tap or type] --> B[Browser: React SPA]
  B <-->|WebRTC audio + tool calls| R[OpenAI Realtime<br/>gpt-realtime-2.1]
  B -->|/api| W[Cloudflare Worker: Hono]
  W --> D[(D1: products, stock,<br/>FTS5, graph, colour pairs)]
  W --> I[(R2: 13,871 photos)]
  W -->|styles| L[gpt-6-luna]
  W -->|outfit choices, search rerank| J[Jev classifier<br/>OpenRouter]
```

1. **Call.** The Worker mints a short-lived OpenAI Realtime key. The browser talks to the model directly over WebRTC with server noise reduction and semantic turn detection.
2. **Tools, not talk.** The voice model has 18 tools (search, open item, change colour, check stock, suggest outfit, add to bag, go back, checkout, look up an order, …). Each tool changes the screen and returns what is now on it, so "the second one" always refers to what the customer sees.
3. **Search.** SQLite FTS5 with BM25 in D1 (plural and singular forms both match); Jev reranks the BM25 candidates.
4. **Outfits** (`GET /api/products/:id/outfit`):
   - **Step 0: styles.** In a call, the voice model sends 3 styles with the request. When the customer taps "outfit" on screen, `gpt-6-luna` picks them from the item's photo and the occasion.
   - **Candidates from the graph.** For each slot (top, bottom, outer), keep the item's direct co-purchase neighbours, add items whose embedding is close enough, cut weak ones by a cosine floor, and stop at 20. When the customer names something ("black jeans"), BM25 hits must match too. Colours come from a lift table of colour pairs bought together.
   - **Jev chooses.** One small classification call per slot and style returns a probability for each of the 20 options. Code takes the best free option, so the 3 outfits never repeat a piece.
   - **Filters and cache.** Budget, duplicates and close-up product photos are removed; the result is cached by a hash of its inputs.
5. **Orders.** The bag, stock check and order placement run in the Worker against D1.

### The graph

Built offline from H&M transactions (31.8M rows): items bought by the same customer on the same day form baskets, and pairs that share at least 5 baskets become edges.

- **6,240 items, 119,523 edges** (women 5,448, men 792).
- **node2vec** embeds each item in 32 dimensions. On a time split (train before 2020-06-24, predict pairs first bought after it) it scored link AUC **0.749** vs 0.699 for PPMI-SVD.
- **10,076 colour pairs** with shrunk lift, so a rare colour needs evidence before it is suggested.

Everything is plain tables in D1 (`graph_edges`, `graph_pool`, `color_pairs`); no graph database is needed.

## Engineering decisions

- **Code owns the state, the model owns the words.** Bag contents, stock, prices and what is on screen live in code. The voice model only calls tools, and each tool answers with the real screen. Rules that kept failing as prompt text were moved into code: the customer's gender gate, and returning to the outfit after buying a piece from it (code sets a `from_outfit` flag that the prompt acts on; 12/12 in the follow-up run).
- **Graph first, model second.** Jev only ranks 20 items the graph already supports, instead of searching the whole catalogue. This keeps a request at about 5–6 small Jev calls (plus one style call when the outfit was tapped).
- **Text beats photos for Jev.** In a blind comparison, text-only choices were preferred 32/52 with equal wearability (4.24 vs 4.24), at 1/5 of the cost and half the latency, so photos are off.
- **One Python reference, one Worker.** The recommender was researched in Python, then ported. A golden test replays 50 cases and requires every model request to be byte-identical.
- **Pre-registered evaluation.** The held-out bases, judge and pass floors were frozen (sha256 recorded) before the run.
- **Voice details.** No barge-in until the greeting ends (noise used to cut it), adding to the bag only on an explicit request, numbered outfit cards that carry their kind, and a `keep` option to build an outfit around pieces already in the bag.
- **Serverless on Cloudflare.** One Worker serves the SPA, API, D1 and R2. Rate limits on voice sessions and uncached outfit builds. CI runs types, lint and tests on pull requests and pushes to `main`, then deploys `main`.

## Tech stack

| Part | Used |
|---|---|
| Frontend | React 19, Vite, Tailwind CSS 4, Motion, Zustand |
| Backend | Cloudflare Workers, Hono, TypeScript, Zod |
| Data | D1 (SQLite, FTS5), R2 |
| Voice | OpenAI Realtime over WebRTC (`@openai/agents`), gpt-realtime-2.1 |
| Outfit models | gpt-6-luna (styles), Jev `typesafe/jev-1.14` on OpenRouter (choices) |
| Offline pipeline | Python, DuckDB, node2vec |
| Tests / CI | Vitest on the Workers runtime, GitHub Actions → Cloudflare |

## Deployment

Production runs entirely on Cloudflare, from one Worker:

| Piece | Production setup |
|---|---|
| Worker `callmind` | Serves the built SPA as static assets and the Hono API under `/api` |
| D1 `callmind` | 6,200 products, 58,306 variants with stock, FTS5 index, 236,558 graph edge rows, 10,076 colour pairs, orders, outfit cache (31.7 MB) |
| R2 `callmind-images` | 13,871 product photos (480 px WebP) served through `/api/images/*`, plus 13,871 JPEG copies read by the style step |
| Secrets | `OPENAI_API_KEY` (Realtime key minting, style step), `OPENROUTER_API_KEY` (Jev), set with `wrangler secret put` |
| Rate limits | Site-wide cost guards (Workers rate-limit bindings): 5 new voice sessions/min and 20 uncached outfit builds/min, then 429 |
| CI/CD | GitHub Actions on pull requests and pushes to `main`: seed build, type check, lint, 302 tests; on `main` it applies D1 migrations and deploys with `wrangler deploy` |

The API key for voice never reaches the browser: the Worker mints a short-lived Realtime client secret per call.

## Known limitations

- **The outfit judge is an LLM**, not a stylist panel, and 1 in 4 outfits still has a defect it can name. In an earlier round the same judge agreed only weakly with the owner's own ratings (quadratic κ 0.31).
- **Voice was tested with typed turns** in a headless browser, not with live speech and real background noise. Time to greeting, barge-in delay and outfit latency are not yet measured on the deployment.
- **Close-up photo detection is a simple border test**: 253 of 13,905 source photos are flagged; some close-ups of white garments are missed.
- **Jev runs on text only**, so it cannot see fabric or print; some work outfits may still look casual.
- **The data is H&M's, from 2018–2020.** The catalogue is fixed at 6,200 products; prices are synthetic.
- **Voice costs money per minute** on the deployed site, so it may be paused when the budget runs out. The rate limits are site-wide, so a busy visitor can briefly block others.
- **Search quality on the English catalogue is modest**: BM25 alone scores P@3 0.39 on 32 test queries; the Jev rerank has not been re-measured on this catalogue.
