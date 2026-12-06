# Graph Outfit Recommender + English Catalog Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the outfit recommender as a simple, explainable graph pipeline (H&M co-purchase network → embedding + BM25 candidates → step 0: the top 3 styles for the base → 3 parallel Jev `choice` chains, one per style → 3 outfits) and, only if the blind judge's absolute scores clear the pre-registered floors and the owner says go, switch the demo shop to an English-only catalog taken from that network.

**Architecture:** Offline Python under `bench/graph/` (DuckDB is the only reader of H&M parquet; resumable stages of < 150 s each) builds the network, a colour-pair table (which colours sell together per role pair), the catalog, photos (WebP for display + a 480 px JPEG copy of every colour for Jev), embeddings and a BM25 index into `.cache/graph/`. A Python reference of the online steps (candidates per slot → step 0: the voice brain's model (`BRAIN_MODEL`, today `gpt-6-luna`) ranks 3 styles from a fixed list, looking at the base in the selected colour → 3 style chains in parallel, each one Jev `choice` call over 20 whole-outfit options for the core slot, then one for the next slot; each candidate is shown in its colour with the highest co-purchase lift against the base colour) produces 3 outfits per (base, context) and caches them. P4 measures G's 3 outfits per base with the existing blind GPT judge on a frozen holdout (absolute scores with CIs; the last A1 holdout numbers are shown as a reference only, different catalog). P5 ports G to the Worker, if it clears the floors and the owner says go (D1 + R2; the voice brain passes the 3 styles in `suggest_outfit`, a UI tap runs step 0 in the Worker; a Jev or step-0 failure returns an explicit error, never fallback outfits) with a 3-outfit grid and English everywhere.

**Tech Stack:** Python 3.12 via `uv run --no-project` (duckdb, networkx, numpy, scipy, gensim, pillow; stdlib `sqlite3` FTS5 for BM25, stdlib `urllib` for Jev and the style call), Node ≥ 18 for the judge (`bench/reco/judge_gpt.mjs`), OpenRouter Decisions API (`typesafe/jev-1.14`, `choice` questions), OpenAI Responses API (model = `BRAIN_MODEL`, today `gpt-6-luna`; structured output, step 0 only), later TypeScript + Hono + D1 + R2 + React.

**Spec (binding):** the owner's brief of 2026-12-06 (pipeline steps 1-9, evaluation, phases), restated below where it fixes a value. Background (read, do not redo): `.superpowers/sdd/2026-11-26-voice-fashion-shop/reco-loop/summary.md`, `.cache/reco/judge_h1/report.md`, last rows of `docs/cv-metrics.md`, `.superpowers/sdd/2026-11-26-voice-fashion-shop/reco-graph/` (`graph-design.md`, `debate/opus-critique.md`, `debate/final-design.md`, `debate/opus-scripts/build.py`). The older voice-shop spec `docs/superpowers/specs/2026-11-26-voice-fashion-shop-design.md` still governs everything this plan does not change.

## Settled decisions (verbatim from the owner; do not re-open)

1. English only everywhere (H&M English names/descriptions, UI, outfit reasons, voice prompts, search). Climate follows the data (Northern-European seasons).
2. No data enrichment at first: no LLM labelling of season/formality/style. Use H&M fields as they are. Add an attribute later ONLY if the judge shows that defect type is frequent, with the cheapest fix (e.g. A1's keyword warmth rule, or one offline Jev formality pass).
3. No logistic ranker and no GNN in the product.
4. The UI shows 9 outfits (combos) at once (no 3-per-page paging); the voice assistant reads the first 2-3. **Superseded by D5** (3 outfits at once; the voice reads all 3).

## Owner decisions after the first draft (2026-12-06; these OVERRIDE the brief and every task below)

The tasks below were written before these decisions. Before P1 starts, the affected tasks (header/architecture, G7, G8, G9, G10, G12, G13, G14, G16, G17, G18) must be revised to match this section and approved by the owner.

- **D5. 3 outfits, not 9.** Replaces decision 4: the UI shows 3 outfits at once, the voice reads all 3. P4 compares 3 outfits per base (new pipeline vs A1 top 3) (superseded: P4 measures G alone, see overrides).
- **D6. Step 9 is replaced by style-led chains:**
  - **Step 0 (style pick):** a fixed style list in `g_params.json` (women 10: smart casual, office, minimal, classic, relaxed weekend, sporty, streetwear, romantic, boho, evening out; men 8: smart casual, office, minimal, classic, relaxed weekend, sporty, streetwear, outdoor; the owner may edit). **GPT-6.1 luna** (OpenAI; the repo's brain uses `gpt-6-luna` today, confirm the exact model id with the owner) looks at the base item (text + photo) and the context and returns the **top 3 styles** from that list (structured output, enum of the list). **Voice path (owner decision):** the voice brain (`gpt-6-luna`) picks the 3 styles itself, from the same fixed list, inside its `suggest_outfit` tool call (new param `styles`: up to 3 values of the enum; it uses the customer's words when a style is named), so a voice request has no extra round. The separate luna step-0 call runs only when the outfit is opened by tapping in the UI (no voice turn). Cache by (base, context).
  - **Steps 1-2 (3 chains in parallel, one per style):** chain k = Jev `choice` question over the 20 core-slot combos (each option = base + one candidate, described as a whole combo) under style k + context → 1 pick; then Jev `choice` over the 20 next-slot combos (base + chosen core + one outer) plus an option "no layer needed" → 1 pick. A dress base has one step (outers + none). Total: 6 Jev calls in 2 rounds on the voice path (+1 luna call and a 3rd round only on a UI tap); target < 5 s cold, < 0.1 s cached (measure).
  - **No duplicates:** if two chains pick the same item, the later chain (order = style rank) takes its next-highest option from the `choice` probabilities (no extra call). Same for outers.
  - The separate "contrast" picks are dropped; the 3 styles give the variety. Reason shown = style name (e.g. "Smart casual"), or "Matching set" when a pair is a same-line set.
  - The 20 candidates per slot are shared by the 3 styles (only the instructions differ). Split per style (BM25 on style keywords) only if the pilot shows the 3 outfits are too similar.
  - Jev `choice` returns a probability for every option (OpenRouter Decisions docs); only the top pick is used, so options summing to 1 is not a problem.
- **D7. Photos to Jev:** Jev takes text + images in one request, PNG/JPEG only, 256-1568 px per side. P1 writes a JPEG copy (480 px) next to each WebP for Jev. The P3 pilot runs the same 20 bases text-only and text+photos and reports cost, latency (median/p90) and duplicate rate; the owner picks.
- **D8. USD only** (already applied to this plan): integer US cents, prices end in .99, shipping $4.99, free from $50.
- **D9. G17 UI is an Opus implementer** (owner confirmed); the grid shows 3 combos.
- **Revision (2026-12-06):** the header, Global Constraints, Review Focus, File map, Task list, G3, G7-G10, G12-G14 and G16-G18 (plus cross-references in G11, G15, G19 and the Open questions) now follow D5-D9; the owner's answers to the Open questions (2026-12-06) are applied; the owner approves this revision before P1 starts.
- **Owner overrides, round 2 (2026-12-06):** D5's "P4 compares 3 outfits per base (new pipeline vs A1 top 3)" is superseded: P4 measures G alone with the blind judge (absolute scores, pre-registered go floors; A1 numbers shown only as a reference, different catalog), and G11 (A1 adapter) is removed. D6's "up to 3 values" is superseded by exactly 3 styles (Open question 15) and its "confirm the exact model id" by the voice brain's `BRAIN_MODEL` (Open question 2). Candidate colours come from learned colour pairing, built in G1/G2 (Open question 20). Jev and step-0 calls are never retried (Open question 21).
- **Owner overrides, round 3 (2026-12-06, after an independent Opus review):** holdout back to 80 bases (Open question 1); the go floors are decided and gated (Open question 25); a product's colours are ordered by sales, so "first colour" means best seller everywhere (Open question 26); round-2 candidate colours use the base and the chosen core (Open question 27); one colour eligibility filter (Global Constraints); a duplicate or missing style in the step-0 answer is a `STYLE_FAILED` error.

## How this plan runs (owner's rules)

- **Coding:** one Sonnet subagent per task (`model: "sonnet"`, effort medium). **Review:** a Sonnet reviewer per task. **Phase gate:** an Opus review of the whole phase diff after the last task of P1, P2, P3, P4 and P5 (review only, no coding). Exception: G17 (3-outfit grid UI) is a design task → Opus implementer, effort medium (owner memory rule "Design tasks use Opus"); its per-task reviewer stays Sonnet.
- **Strictly sequential**, one task at a time.
- **Owner reviews before every commit.** Implementers never commit. Leave changes uncommitted and run `git add -N <new files>` so they show in VS Code's Changes panel. "Commit `<msg>`" below means: put the message in the report; the controller commits only when the owner says "commit". After a fix, stop again.
- **Stop after every task** and after every phase. Report to the owner **in Vietnamese**: files, hand-written line count, the task's **Bạn kiểm tra** list. Code, identifiers, comments and docs are English.
- **Record measured results** in `docs/cv-metrics.md` after every task (real numbers, date, how). Each task names its row.
- **Never push**, never `wrangler login`, `deploy` or any `--remote` command. Local D1/R2 (`--local`) is fine.
- **Keys:** agents never read, print or handle `OPENROUTER_API_KEY`, `OPENAI_API_KEY`, `ADMIN_*` or `~/.codex/auth.json`. Live step-0 + Jev runs and GPT-judge runs go through `.cmd` files the owner double-clicks (`bench/graph/run_jev.cmd`, which needs `OPENROUTER_API_KEY` and `OPENAI_API_KEY`; `bench/graph/run_judge_g1.cmd`). Agents run the same code with `--mock`.
- **Ledger:** new file `.superpowers/sdd/2026-12-06-graph-reco/progress.md` (gitignored, local). One line per event (task start/end, owner decision, measured number). If missing, rebuild from `git log` + `git status`. If quota runs out mid-task: write the exact resume point (stage name, last done file) in the ledger and schedule a resume 5 hours later.
- **180 s rule:** every agent shell call must finish in < ~180 s (the repo may be reached through a VM shell where background processes die with the call). Long work is split into named, idempotent stages that write `.done` markers or skip finished output, and long loops take `--budget SECONDS` (default 150) and resume on the next call. On native Windows the owner may run `all` / `--budget 0` in one go.

## Global Constraints

- **Python command (every Python step):** `PY="uv run --no-project --python 3.12 --with duckdb --with networkx --with numpy --with scipy --with gensim --with pillow python -B -I"`; set `PYTHONIOENCODING=utf-8` (PowerShell: `$env:PYTHONIOENCODING='utf-8'`). `-I` ignores `PYTHON*` env vars and does not put the script dir on `sys.path`, so every script starts with `sys.stdout.reconfigure(encoding="utf-8")` and `sys.path.insert(0, str(Path(__file__).resolve().parent))` (pattern of `bench/reco/judge_export.py:18`).
- **Untrusted data:** only DuckDB opens `.cache/articles.parquet` and `.cache/hm/train-0000{0..6}-of-00007.parquet`; photos come from the remote zip via `HttpRange` (as `seed/pick_catalog.py`) and are decoded only by Pillow inside `$PY`. All outputs go to gitignored `.cache/graph/`.
- **Colour eligibility (one filter, used by the G2 colour pairs and G3):** an article counts only if its `colour_group_name` is not `Other`, `Unknown` or `Transparent`, and its product name does not match the multipack rule of `seed/pick_catalog.py:33` (`MULTIPACK = \b\d+\s*pk\b|\d+-pack|multipack`, case-insensitive; the whole product is skipped); G3 additionally keeps only colours with a good photo. The `graphical_appearance_name IN ('Solid', 'Melange', 'Denim')` filter of `seed/pick_catalog.py:127` is **not** applied: it kept the old 269-product shop to plain items whose colour name describes them fully, while G's products are network nodes already validated by co-purchases, and prints carry a usable `colour_group_name`. (Sections are already filtered by the node rule.)
- **Colour order:** a product's catalog colours are its eligible colours sorted by basket sales (G2 `colour_n`, desc; ties by article order), top 3 (G3). "First colour" therefore means the best seller everywhere: UI default, pilot and P4 holdout base colour, G5 fallback `colour_group`.
- **Constants (from the brief):** `N = 9,080,182` same-day baskets (basket = distinct `(customer_id, t_dat)`); time split `CUTOFF = '2020-06-24'`; complementary roles top-bottom, top-outer, bottom-outer, dress-outer; edge = same gender + `n_ab >= 10` (men `>= 5`) + `lift >= 2`; `w = ln((n_ab+1)/(E_ab+1))`, `E_ab = n_a*n_b/N`; node filter `n >= 100` baskets; excluded sections exactly `'H&M+'`, `'Mama'`, `'Womens Nightwear, Socks & Tigh'`, `'Men Underwear'`, `'Womens Swimwear, beachwear'` (strings as stored, see `debate/opus-scripts/build.py`); LCC per gender then iterative prune strength `< 3`.
- **Embedding settings:** walks 10 per node × 40 steps, p = q = 1 (weighted DeepWalk), skip-gram window 5, 32 dims, seed 7, 1 worker; SVD = 32 dims. Pair counts only from baskets holding 2..30 outfit products (as the graph studies, `reco-graph/scripts/s1.py`).
- **Online settings** (all in `bench/graph/g_params.json`, frozen before P4): 20 candidates per slot (shared by the 3 styles), ≤ 5 direct neighbours reserved per slot, 60 BM25 hits max, 3 outfits per base; style lists women 10 / men 8 (D6; the owner may edit them until the freeze); step 0 = the voice brain's model, read from `BRAIN_MODEL` in `wrangler.jsonc` (today `gpt-6-luna`; Open question 2), on `https://api.openai.com/v1/responses`, base text + the JPEG of the selected base colour + context in, structured output = 3 ranked labels of the base gender's list out; on the voice path the brain sends exactly 3 labels itself and step 0 is skipped; Jev model `typesafe/jev-1.14`, endpoint `https://openrouter.ai/api/alpha/decisions`, one `choice` question per call whose answer is a probability per option, cost = `usage.cost` (`worker/lib/rerank.ts` uses `noul` / `answers.<id>.noul` today; the exact `choice` shape is VERIFIED in G8); `jev.images` = text-only or text + JPEG photos, set by the owner after the G10 pilot. Base colour = the colour the shopper selected (UI) or the one on screen / named (voice), default the first colour; it is a request parameter and part of `context_key`; each candidate is described and shown in its catalog colour with the highest co-purchase lift against the base colour for that role pair (`colour_pairs.json`: pairs with n_ab ≥ 20 and lift ≥ `colour.minLift` 1.0), else its most-sold catalog colour (Open question 20); in round 2 the lift is the mean against the base colour and the chosen core's colour (Open question 27); the rule is deterministic, so `context_key` needs only the base colour. No retries: every Jev and step-0 call is one attempt (Open question 21). Duplicate rule: chains are resolved in style-rank order and a later chain takes its next-highest option of the same call; "no layer needed" may repeat (not on dress bases, Open question 16). No outer cap, no contrast picks.
- **English reasons (fixed copy):** the style label exactly as in `g_params.json` (e.g. `"Smart casual"`), or `"Matching set"` when any pair of the outfit is a same-line set. No fallback outfits and no fallback reasons: a Jev or step-0 failure is an explicit error (G16, Open question 18).
- **Prices (owner decision 2026-12-06): USD only, no VND anywhere.** Stored and sent as integer US cents (`price INTEGER` keeps its type; contracts stay integers), shown as `$24.99`. Price = FNV-1a over the code string (same hash as `shop.shop_price`) picking whole dollars inside a USD range per category, minus 1 cent (every price ends in .99). Shipping $4.99 (`499`), free from $50 (`5000`).
- Allowed new Python deps: only through `uv run --with` (gensim for skip-gram, scipy for sparse SVD, networkx for components). No new npm dependency.

## Review Focus

1. A base whose slot has no candidate above p10 and no explicit request (a niche item) → the slot still returns candidates (the 20 nearest, flagged `fallback`), never an empty list. → G7 test `test_no_request_never_empty`.
2. An explicit request far from the base ("a winter coat" for a summer top) → matching coats below p10 are kept and ranked by distance, not dropped. → G7 test `test_explicit_request_keeps_far_items`.
3. Jev or the step-0 style call fails (timeout, 429, non-2xx, malformed JSON, missing option probabilities; a duplicate or missing style in the step-0 answer) → no retry anywhere: in the Python runs the call raises `JevError` with the HTTP status and a short body excerpt, and the run stops at that request and reports it (request id, call, status, excerpt); nothing is written to either cache; no key text in any log or exception. → G8 tests `test_call_fails_fast_with_status` and `test_error_text_has_no_key` (both clients), G9 test `test_run_stops_on_first_error`. In the Worker: one attempt, then 502 `{"error": "JEV_FAILED"}` or `{"error": "STYLE_FAILED"}` with the upstream status and a short reason in `details` (no key text), logged, caches nothing and shows no fallback outfits; the UI shows an error state and the voice tells the customer it failed (G16-G18 error-path tests).
4. Fewer than 3 core candidates (tight budgets, niche bases) or two chains picking the same item → a chain drops out only when its slot has no free option; never a duplicate core or outer ("no layer needed" may repeat, except on dress bases); the later chain takes its next-highest option without an extra call; no crash; the report counts short lists and duplicate resolutions. → G9 tests `test_short_candidate_list` and `test_duplicate_takes_next_option`.
5. H&M descriptions are free text: quotes, `"`, FTS5 operators (`AND`, `NEAR`, `*`) or an empty description in a query or index row → no FTS5 syntax error, query words are quoted as in `worker/db/catalog.ts`. → G6 test `test_fts_injection_is_quoted`.
6. The voice brain sends a style outside the base gender's list (e.g. "Boho" for a men's item) or not exactly 3 distinct labels → 400 naming the valid labels, which the voice tool returns to the brain as a ToolError; never a silent default or a step-0 top-up. → G7 test `test_parse_styles`, G16 vitest.
7. The selected colour reaches Jev and step 0: base text and photo use the shopper's colour, not the first colour; an unknown colour → 400 listing the base's colours; two colours of one base give different cache keys; each candidate's colour follows the colour-pair lift against the base colour, else its most-sold colour. → G2 test `test_colour_lift_ordering`; G7 tests `test_resolve_colour`, `test_context_key_stable`, `test_pick_colour`; G8 test `test_base_colour_used`; G16 vitest.

---

## File map

| file | phase | responsibility |
|---|---|---|
| `bench/graph/network.py` | P1 | DuckDB stages: baskets (with the article = colour kept), pair counts, node meta, network (edges, LCC, prune, same-line flags), colour pairs, `network.json` + `colour_pairs.json` + report |
| `bench/graph/graph_lib.py` | P1 | pure functions: edge weight, edge rule, components, strength prune, same-line flag, colour-pair lift |
| `bench/graph/catalog.py` | P1 | catalog = network ∩ English content ∩ photos; colours, price, slug → `catalog.json` |
| `bench/graph/images.py` | P1 | resumable photo download (≤ 3 colours/product) → `.cache/graph/img/*.webp`, a 480 px Jev JPEG of every colour (same set as the WebPs) → `.cache/graph/jev/*.jpg`, `images.json` |
| `bench/graph/colour_hex.json` | P1 | fixed H&M `colour_group_name` → hex table (display) |
| `bench/graph/embed.py` | P2 | walks, skip-gram, PPMI-SVD, time-split AUC, choice, thresholds, fallback vectors |
| `bench/graph/bm25.py` | P3 | sqlite FTS5 index + `search()` |
| `bench/graph/candidates.py` | P3 | steps 5-8: context, slots, candidates per slot with the distance rule |
| `bench/graph/jev.py` | P3 | LLM calls: Jev styling guide + `choice` bodies, step-0 style body + schema, shared HTTP client, mocks, caches |
| `bench/graph/assemble.py` | P3 | step 0 + 3 style chains (D6): rounds, duplicate rule, reasons |
| `bench/graph/g_run.py` | P3/P4 | CLI: `pilot`, `holdout`, `--mock`/`--live`, `--images`, report |
| `bench/graph/g_params.json` | P3 | all online parameters incl. style lists and `jev.images` (frozen in P4); the step-0 model is `BRAIN_MODEL` in `wrangler.jsonc`, not here |
| `bench/graph/pilot_contexts.json` | P3 | the pilot's contexts (hand-written, brain-style keyword lists) |
| `bench/graph/run_jev.cmd` | P3 | owner double-click: live step-0 + Jev runs (reads `OPENROUTER_API_KEY` and `OPENAI_API_KEY` from `.dev.vars`, never prints them) |
| `bench/graph/prereg_p4.md` | P4 | pre-registered P4 protocol (tracked, reviewable) |
| `bench/graph/judge_export_g.py` | P4 | freeze + blind packets (1 request per base, G's 3 outfits) |
| `bench/graph/run_judge_g1.cmd` | P4 | owner double-click: GPT judge runs 1 and 2 |
| `bench/reco/judge_score.py` | P4 | + `g` mode (G alone: absolute means with CIs, go floors, A1 reference row) |
| `bench/graph/selftest_*.py` | all | assert-based selftests, one per task |
| P5 files | P5 | see G15-G19 (new: `shared/styles.ts`) |

## Task list

| id | phase | title | model | est. runtime (compute) | owner-run? |
|---|---|---|---|---|---|
| G1 | P1 | Baskets + pair counts (DuckDB stages) | sonnet | ~10-15 min in ~17 stages | no |
| G2 | P1 | Network: edges, LCC, prune, same-line flags, colour pairs, report | sonnet | ~2-3 min | no |
| G3 | P1 | Catalog export + photos | sonnet | catalog ~30 s; photos ~30-60 min in ≤150 s chunks | no |
| — | P1 | **Opus phase review + owner stop** | opus | — | review |
| G4 | P2 | Walks, skip-gram, PPMI-SVD (train + all) | sonnet | ~4 min in 6 stages | no |
| G5 | P2 | Time-split AUC, method choice, p10/p25, fallback | sonnet | ~30 s | no |
| — | P2 | **Opus phase review + owner stop** | opus | — | review |
| G6 | P3 | BM25 index (sqlite FTS5) | sonnet | ~10 s | no |
| G7 | P3 | Candidates per slot (steps 5-8) | sonnet | < 1 s per request | no |
| G8 | P3 | Jev styling prompt, style pick, client, mock, cache | sonnet | — | no |
| G9 | P3 | Style chains (step 0 + 3 Jev chains) + `g_run.py` mock run | sonnet | mock 20 bases < 10 s | no |
| G10 | P3 | 20-base Jev pilot, text-only vs text + photo | sonnet (prep) | owner run ~5-10 min (60 requests) | **yes** (`run_jev.cmd pilot`) |
| — | P3 | **Opus phase review + owner stop** | opus | — | review |
| G11 | P4 | removed by owner 2026-12-06 (no A1 comparison) | — | — | — |
| G12 | P4 | Pre-register the P4 evaluation + freeze | sonnet | ~10 s | owner approves text |
| G13 | P4 | G arm on the holdout + blind export | sonnet (prep) | owner run ~6-8 min (80 requests) | **yes** (`run_jev.cmd holdout`) |
| G14 | P4 | Judge runs + scoring + defect report | sonnet (prep) | owner run ~25 min (160 requests) | **yes** (`run_judge_g1.cmd`) |
| — | P4 | **Opus phase review + owner go/no-go** | opus | — | review |
| G15 | P5 | D1 migration + English seed + R2 images | sonnet | seed build ~1 min | R2 remote upload: **yes** |
| G16 | P5 | Worker outfit pipeline (step 0 + style chains + cache) | sonnet | — | live smoke (both keys): **yes** |
| G17 | P5 | 3-outfit grid UI | **opus** (design) | — | no |
| G18 | P5 | English only: i18n, search, voice prompts/tools | sonnet | — | live voice smoke: **yes** |
| G19 | P5 | End-to-end checks + metrics | sonnet | ~5 min | voice bench: **yes** |
| — | P5 | **Opus whole-branch review** | opus | — | review |

**P5 is gated on P4:** both pre-registered go floors of G12 hold and the owner says go after reading the G14 report. Otherwise stop after G14: production keeps v1/v2.

---

## Phase P1: network + catalog export + images

### Task G1: Baskets + pair counts (DuckDB stages)

**Files:**
- Create: `bench/graph/network.py` (stages `file0`..`file6`, `basket`, `pairs0`..`pairs7`, `meta`; later stages added in G2), `bench/graph/selftest_network.py`
- Reads: `.cache/hm/train-0000{0..6}-of-00007.parquet`, `.cache/articles.parquet`, `bench/reco/role_map.json`
- Writes: `.cache/graph/g.db`, `.cache/graph/tmp/`, `.cache/graph/<stage>.done`

**Interfaces:**
- Produces tables in `g.db`: `braw(c UBIGINT, d VARCHAR, code BIGINT, aid BIGINT)` (`aid` = `article_id` = product + colour) → `b(c, d, code)` (distinct, outfit-role + gender products only, all dates; defined exactly as before, so N and the pair counts do not change) and `bcol(c, d, code, aid)` (distinct with the article, read by the G2 `colours` stage); `nfile(i INT, nb BIGINT, nb_tr BIGINT)`; `n(code, n, n_tr)`; `meta_n(k VARCHAR, v BIGINT)` with `N` and `N_tr`; `b2` = rows of `b` whose basket holds 2..30 such products; `p(a BIGINT, o BIGINT, nab INT, ntr INT)` with `a < o`, `nab >= 3`; `meta(code, pname, pt, sec, dep, gg, app, pcol, role, gender, n, n_tr)` (columns as `reco-graph/scripts/s1.py` `art`/`meta`).
- CLI: `$PY bench/graph/network.py <stage>|all`; each stage is a no-op when its `.done` marker exists.

- [ ] **Step 1: Write the selftest skeleton** `bench/graph/selftest_network.py` with `test_stage_markers()`: a stage function called twice on a temp DuckDB (in-memory toy tables, no parquet) inserts once (row count unchanged on the second call); `test_colour_rows_keep_basket_counts`: a toy basket holding one product in two colours → `b` 1 row, `bcol` 2 rows, counted once in N. Run `$PY bench/graph/selftest_network.py` → FAIL (module missing).
- [ ] **Step 2: Implement stages in `network.py`**, copying the proven SQL of `.cache/reco/hop1/hop1.py` (stage `file<i>`) and `reco-graph/scripts/s1.py` (`bk`, `b2`, `p`, `art`, `meta`), with these changes:
  - `file<i>` also keeps `article_id` as `aid` and counts `nb_tr` = distinct baskets with `t_dat < CUTOFF` in that file; filter `article_id // 1000 IN meta codes` where meta = products whose `product_type_name` maps to top/bottom/dress/outer and `index_group_name` maps to men/women in `role_map.json` (as hop1).
  - `basket`: `b` (`SELECT DISTINCT c, d, code FROM braw`), `bcol` (`SELECT DISTINCT c, d, code, aid FROM braw`), `n(code, n, n_tr)`, `meta_n` (`N = sum(nb)`, `N_tr = sum(nb_tr)`), then drop `braw`, `CHECKPOINT`.
  - `pairs<k>` (k = 0..7): `INSERT INTO p SELECT x.code, y.code, count(*), count(*) FILTER (WHERE x.d < CUTOFF) FROM b2 x JOIN b2 y ON x.c=y.c AND x.d=y.d AND x.code<y.code WHERE x.code % 8 = k GROUP BY 1,2 HAVING count(*) >= 3` (partition by the first product, so each pair lives in exactly one partition and the HAVING is exact; `>= 3` keeps test-window pairs for the AUC of G5).
  - DuckDB settings as hop1: `memory_limit='1800MB'`, `threads=4`, `temp_directory='.cache/graph/tmp'`, `preserve_insertion_order=false`.
  - Every stage logs `[  12s] stage: rows` and exits; `all` runs the remaining stages in order.
- [ ] **Step 3: Run the selftest** → PASS.
- [ ] **Step 4: Run the stages** one call each: `file0`..`file6`, `basket`, `pairs0`..`pairs7`, `meta`.
  Expected: after `basket` the log prints `N 9080182` (exact; stop and report if different). Each call < 150 s; if a `pairs<k>` call exceeds 150 s, raise the partition count to 16 (constant `PAIR_PARTS`) and rerun the missing partitions only.
- [ ] **Step 5: Commit** `feat(graph): resumable basket and pair counts` (leave uncommitted, `git add -N bench/graph/network.py bench/graph/selftest_network.py`).

**Acceptance:** `N = 9,080,182`; `p` has ≥ 1,185,087 rows with `nab >= 5` (graph-design count) and no row with `a >= o`; `bcol` distinct `(c, d, code)` = `b` rows; all stages idempotent (second `all` prints only "already done").
**Expected runtime:** files ~20-40 s each, basket ~60 s, pairs ~60-120 s each, meta ~10 s; ~10-15 min total.
**cv-metrics row:** `| <date> | G1 Graph baskets + pairs | Rebuild of H&M same-day baskets | N <N>, outfit-product baskets <rows of b>, article rows <rows of bcol>, pairs with >= 5 shared baskets <count>, <stages> stages, total <min> | bench/graph/network.py (DuckDB <ver>) |`

**Bạn kiểm tra:**
- Đọc `bench/graph/network.py`: mỗi stage chỉ dùng DuckDB đọc parquet, không có Python nào khác mở file H&M.
- Xem log: dòng `N 9080182` đúng con số cũ (giữ màu không làm đổi `b` và `N`); chạy `all` lần hai chỉ in "already done".
- `.cache/graph/` không xuất hiện trong VS Code Changes (đã gitignore).

### Task G2: Network: edges, LCC, prune, same-line flags, colour pairs, report

**Files:**
- Create: `bench/graph/graph_lib.py`
- Modify: `bench/graph/network.py` (stages `net`, `colours`), `bench/graph/selftest_network.py`
- Writes: `.cache/graph/network.json`, `.cache/graph/colour_pairs.json`, `.cache/graph/network_report.md`

**Interfaces:**
- `graph_lib.edge_weight(n_ab: int, n_a: int, n_b: int, N: int) -> float` = `ln((n_ab+1)/(n_a*n_b/N + 1))`
- `graph_lib.is_complementary(ra: str, rb: str) -> bool`
- `graph_lib.keep_edge(n_ab: int, lift: float, gender: str) -> bool` (`n_ab >= 10`, men `>= 5`; `lift >= 2`)
- `graph_lib.largest_component(nodes: set[int], edges: list[tuple[int, int, float]]) -> set[int]` (networkx)
- `graph_lib.prune_by_strength(nodes: set[int], edges: list[tuple[int, int, float]], min_strength: float = 3.0) -> set[int]` (repeat until no node has strength < 3)
- `graph_lib.name_tokens(name: str) -> list[str]`; `graph_lib.same_line(name_a: str, name_b: str, df: dict[str, int], max_df: int = 20) -> bool` (shares a token with letters only, length ≥ 3, catalog document frequency ≤ 20, not in `{"ed","pc","div","sc","ce","lw","edc"}`)
- Produces `.cache/graph/network.json`:
  `{"N", "N_tr", "cutoff", "nodes": [{"code", "role", "gender", "n", "n_tr", "pt", "sec", "dep", "pname"}], "edges": [[a, b, n_ab, n_tr, w, lift, is_set]], "train_edges": [[a, b, n_tr, lift_tr, w_tr]], "test_pairs": [[a, b, n_te]]}` where `train_edges` = node pairs passing `keep_edge` on train counts (`n_tr`, `lift_tr = n_tr*N_tr/(n_a_tr*n_b_tr)`), `w_tr = edge_weight(n_tr, n_a_tr, n_b_tr, N_tr)`, and `test_pairs` = complementary same-gender node pairs with `n_te = nab - ntr >= 3`.
- `graph_lib.colour_lift(n_ab: int, n_a: int, n_b: int, M: int) -> tuple[float, float]` = (lift `n_ab*M/(n_a*n_b)`, `w = edge_weight(n_ab, n_a, n_b, M)`).
- Stage `colours` (DuckDB, after `net`): eligible (Global Constraints) `bcol` rows of network nodes in the 2..30-product baskets of `b2`, `aid` → `colour_group_name` through `.cache/articles.parquet`. Per gender and ordered complementary role pair (base role → partner role): `M` = baskets with ≥ 1 item of each role, `n_a` = of those, baskets with a base-role item of colour a, `n_b` = with a partner-role item of colour b, `n_ab` = with both; a pair is kept when `n_ab >= 20` (floor). Per node product and colour: `n` = distinct baskets over all of `bcol`. Split into `colours<k>` partitions (by `c % 8`) only if a call exceeds 150 s. Produces `colour_pairs.json` = `{"floor": 20, "pairs": {"<gender>|<base role>|<partner role>": {"<base colour>": {"<partner colour>": [n_ab, lift, w]}}}, "colour_n": {"<code>": {"<colour>": n}}}` (both orientations of every role pair) and a `## Colour pairs` section in `network_report.md`: top 5 partner colours for Black, White, Beige and Dark Blue per role pair and gender; coverage = share of (gender, role pair, base colour) cells with ≥ 1 pair above the floor; share of `bcol` rows with a known colour.

- [ ] **Step 1: Write failing tests** in `selftest_network.py`:
  - `test_edge_weight`: `edge_weight(10, 1000, 1000, 9_080_182)` ≈ `ln(11/(1000*1000/9_080_182 + 1))` (abs err < 1e-9).
  - `test_keep_edge`: `keep_edge(9, 3.0, "women") is False`, `keep_edge(10, 2.0, "women") is True`, `keep_edge(5, 2.0, "men") is True`, `keep_edge(50, 1.99, "men") is False`.
  - `test_complementary`: top-bottom, top-outer, bottom-outer, dress-outer true (both orders); top-top, dress-top, dress-bottom false.
  - `test_prune_cascade`: triangle X–Y, Y–Z, X–Z (w 2.0 each) plus a tail Z–C (w 1.0), C–D (w 2.5): first D drops (2.5 < 3), then C (1.0 < 3); final set `{X, Y, Z}` (Z keeps 4.0); same result for any input order.
  - `test_lcc_per_gender`: two components → only the larger is kept.
  - `test_same_line`: `same_line("Bate skinny blz", "Bate skinny trs", df)` True with `df={"bate": 2, "skinny": 900}`; `same_line("Basic tee", "Slim jeans", df)` False; prefix-only match `("ED Lou top", "ED Kim skirt")` False.
  - `test_colour_lift_ordering`: toy baskets in an in-memory DuckDB through the `colours` SQL: Black top + Beige trousers in 30 baskets, Black top + Red trousers in 5 → lift(Black → Beige) > lift(Black → Red), the Red pair (below the floor) is absent, `colour_n` counts a basket once per colour.
- [ ] **Step 2: Run** `$PY bench/graph/selftest_network.py` → FAIL.
- [ ] **Step 3: Implement `graph_lib.py`** and stage `net` in `network.py`: candidates = `meta` rows with `n >= 100` and section not excluded → edges from `p` with complementary roles + same gender + `keep_edge` → per gender `largest_component` → `prune_by_strength` → same-line flag per edge (df over the kept node names) → `network.json` + `network_report.md` (counts by gender × role, median baskets, edges, components after prune per gender, set-edge share, 10 example set edges, 10 top-weight non-set edges).
- [ ] **Step 4: Run** selftest → PASS; then `$PY bench/graph/network.py net`, then `colours`.
- [ ] **Step 5: Commit** `feat(graph): co-purchase network, set flags and colour pairs`.

**Acceptance (brief, measured 2026-12-06):** nodes 6,239 (women 5,448, men 791), dresses 373, outers 649 W / 94 M, median baskets ~1,012. Same inputs and rules should reproduce these exactly; a difference ≤ 2% is accepted with a one-line cause in the report; a larger one → stop and ask the owner (do not tune thresholds). Report the component count per gender after pruning (expected 1; if > 1, report it and ask). Colour pairs: count above the floor, coverage and top pairs reported (no threshold tuning).
**Expected runtime:** `net` < 60 s; `colours` ~60-120 s (estimate).
**cv-metrics row:** `| <date> | G2 Graph network | Outfit co-purchase network | <nodes> items (women <w>, men <m>; dresses <d>; outers <ow> W / <om> M), <edges> edges, median baskets <med>, set edges <pct>%, train edges <t>, test pairs <tp>; colour pairs above floor 20 <k>, coverage <pct>% | bench/graph/network.py net, colours |`

**Bạn kiểm tra:**
- Mở `.cache/graph/network_report.md`: số node có khớp ~6,239 (nữ 5,448, nam 791) không.
- Xem 10 ví dụ "set edge" (cùng bộ, như "Bate skinny blz" + "Bate skinny trs") có hợp lý không.
- Đọc `graph_lib.py`: các ngưỡng (10/5 giỏ, lift 2, strength 3) đúng như brief.
- Xem mục `## Colour pairs`: các màu hay được mua cùng nhau (ví dụ áo đen + quần be) có hợp lý không.

### Task G3: Catalog export + photos

**Files:**
- Create: `bench/graph/catalog.py`, `bench/graph/images.py`, `bench/graph/colour_hex.json`, `bench/graph/selftest_catalog.py`
- Modify: `seed/pick_catalog.py` (last line `main()` → `if __name__ == "__main__": main()` so `HttpRange`, `ZIP_URL`, `ZIP_SIZE` and `MULTIPACK` can be imported; `pick_colors` is not used; behaviour of `npm run seed:pick` unchanged)
- Writes: `.cache/graph/catalog.json`, `.cache/graph/img/<code>-<colour-slug>.webp`, `.cache/graph/jev/<code>-<colour-slug>.jpg`, `.cache/graph/images.json`, `.cache/graph/catalog_report.md`

**Interfaces:**
- Consumes: `network.json` nodes and `colour_pairs.json` `colour_n` (G2).
- Colour choice (Open question 26, replaces `pick_colors`): per product, the eligible colours (Global Constraints) sorted by `colour_n` desc (ties: article order); walk that list and keep the first 3 with a good photo. Measured on the old shop data (approximate, from the 2026-12-06 review): with `pick_colors` order, 75.4% of multi-colour products started with White/Black, 46.8% started with a colour that is not the best seller, and the best seller was missing in 3.2%.
- `catalog.py articles` stage (DuckDB over `.cache/articles.parquet`): per node product all articles `(article_id, colour_group_name, perceived_colour_master_name, graphical_appearance_name, detail_desc)` → `.cache/graph/articles.json`.
- `images.py [--budget 150] [--width 480]`: for each node, colours in sales order as above (max 3 with a good photo), photo `images/<aid[:3]>/<aid>.jpg` from the zip, resized to 480 px wide, WebP q78, written tmp-then-rename (as `pick_catalog.fetch`); resumable (skips existing files; logs done/total); records missing/blank photos in `images.json` `{file: true|false}`. In the same pass (D7) it writes a Jev JPEG copy of every colour that gets a WebP (same count, ~15k; the base photo sent to Jev is the colour the shopper selected): 480 px wide, quality 80, `.cache/graph/jev/<code>-<colour-slug>.jpg`. Jev takes PNG/JPEG with 256-1568 px per side; H&M photos are portrait (about 2:3), so 480 px wide gives about 480 × 720, inside the bounds (expected; the stage logs min/max width and height). A photo whose height at 480 px wide would fall outside 256-1568 is scaled so both sides fit instead, and counted. A colour is done when its WebP and its JPEG exist.
- `catalog.py build` → `.cache/graph/catalog.json`: list of `{"code", "slug", "name" (prod_name as is), "ptype", "role", "gender", "section", "department", "appearance", "desc" (detail_desc), "colours": [{"name", "hex", "article", "image": "g-<code>-<slug>.webp", "jev_image": "jev/g-<code>-<slug>.jpg" (R2 key of that colour's Jev JPEG), "n" (baskets of that colour, from `colour_n`; 0 if absent)}], "price" (int US cents), "n", "colour_group" (first colour = best seller)}` for nodes with a non-empty `desc` and ≥ 1 good photo, sorted by code.
- `colour_hex.json`: one hex for every `colour_group_name` present in the catalog (reuse values of `seed/build.ts` `COLOURS` where the English name matches; hand-fill the rest). Display only, not an attribute.
- Price: `usd_price(code, category) -> int` in `catalog.py`: `USD_RANGES = {category: (lo_dollars, hi_dollars)}` (one frozen table in the file, e.g. tee 9-25, trousers 25-50, coat 60-150; ranges reviewed by the owner in this task), `h = fnv1a(str(code))`, `cents = (lo + h % (hi - lo + 1)) * 100 - 1`; a `PTYPE_CATEGORY` map (product type → category; unmapped → `"top"`). `shop.shop_price` is not used.

- [ ] **Step 1: Failing tests** in `selftest_catalog.py`: `test_slug_unique` (two "Basic tee" products → different slugs `basic-tee-<code>`); `test_every_colour_has_hex` (on the real `catalog.json` when present, else skipped with a message); `test_price_is_usd_cents` (int, `% 100 == 99`, inside its category range ×100, deterministic per code); `test_dropped_without_desc_or_photo` (toy node lists); `test_colours_by_sales` (toy product: colours ordered by `n` desc, ties by article order, a colour with a bad photo skipped for the next one, `Unknown` and a multipack product excluded); `test_jev_jpeg_bounds` (toy 1000 × 1500 photo → 480 × 720 JPEG; toy 3000 × 400 → both sides within 256-1568; on real files when present: JPEG, every side within 256-1568, one per WebP colour).
- [ ] **Step 2: Run** `$PY bench/graph/selftest_catalog.py` → FAIL.
- [ ] **Step 3: Implement** `catalog.py` (stages `articles`, `build`) and `images.py`; patch `seed/pick_catalog.py` guard.
- [ ] **Step 4: Run** `$PY bench/graph/catalog.py articles`; `$PY bench/graph/images.py --budget 150` repeatedly until it prints `remaining 0` (or once with `--budget 0` natively); `$PY bench/graph/catalog.py build`; selftest → PASS.
- [ ] **Step 5: Commit** `feat(graph): English catalog export and photos`.

**Acceptance:** catalog size reported (expected close to the 6,239 nodes; every drop counted by cause: no description / no photo); every product has ≥ 1 colour with a photo and a hex; total photo MB and count reported; every WebP colour has a Jev JPEG within 256-1568 px per side (count = WebP count, MB, min/max side reported); `npm run seed:pick` code path unchanged (only the `__main__` guard); share of products whose first colour is the best eligible seller reported (expected ~100%; below only when that colour has no good photo).
**Expected runtime:** articles ~20 s; photos ~15k × ~0.15-0.3 s with 6 threads ≈ 30-60 min (~15-25 budget calls); the Jev JPEG adds ~10-20 ms per colour in the same pass (estimate); build ~5 s.
**cv-metrics row:** `| <date> | G3 Graph catalog | English catalog from the network | <k> products (<pct>% of network; dropped <a> no description, <b> no photo), <photos> photos at 480 px WebP, <MB> MB, <j> Jev JPEGs (480 px, <MB> MB, sides <min>-<max> px), mean <c> colours/product | bench/graph/catalog.py, images.py |`

**Bạn kiểm tra:**
- Mở vài ảnh trong `.cache/graph/img/` (đúng sản phẩm, không trắng trơn); vài file trong `.cache/graph/jev/`: mỗi màu có 1 JPEG (cùng số lượng với WebP), đúng màu, ngang 480 px.
- Xem `catalog_report.md`: bao nhiêu sản phẩm bị loại và vì sao.
- Diff `seed/pick_catalog.py` chỉ có đúng 1 dòng `if __name__ == "__main__":`.
- Xem vài sản phẩm trong `catalog.json`: màu đầu tiên là màu bán chạy nhất (cột `n` giảm dần), không còn ưu tiên Trắng/Đen.

**P1 gate:** Opus reviews the P1 diff; controller stops for the owner.

---

## Phase P2: embeddings + AUC + thresholds

### Task G4: Walks, skip-gram, PPMI-SVD (train + all)

**Files:**
- Create: `bench/graph/embed.py` (stages `n2v-train`, `n2v-all`, `svd-train`, `svd-all`), `bench/graph/selftest_embed.py`
- Writes: `.cache/graph/emb/ids.json` (node codes in row order), `.cache/graph/emb/{n2v,svd}_{train,all}.npy` (float32, L2-normalised rows; zero row = no vector)

**Interfaces:**
- `weighted_walks(adj: dict[int, list[tuple[int, float]]], walks_per_node: int = 10, length: int = 40, seed: int = 7) -> list[list[int]]` (p = q = 1: next node drawn with probability ∝ edge weight; numpy `Generator(PCG64(seed))`; node order sorted; isolated node → walk of length 1)
- `train_skipgram(walks: list[list[int]], dim: int = 32, window: int = 5, seed: int = 7, epochs: int = 5) -> dict[int, np.ndarray]` (gensim `Word2Vec(sg=1, negative=5, min_count=1, workers=1, seed=7, hashfxn=crc32_hash)`; `crc32_hash = lambda s: zlib.crc32(s.encode()) & 0xffffffff` because `-I` ignores `PYTHONHASHSEED`)
- `ppmi_svd(edges: list[tuple[int, int, float]], ids: list[int], dim: int = 32) -> np.ndarray` (symmetric sparse matrix of `max(0, ln(lift))` on the graph's edges, `scipy.sparse.linalg.svds(k=32)`, rows = `U·sqrt(S)`, L2-normalised; svds `v0` fixed from seed 7)
- Graphs: `all` = `network.json` edges with weight `w`; `train` = same node set, `train_edges` with weight `w_tr` (lift = `lift_tr`).

- [ ] **Step 1: Failing tests** in `selftest_embed.py`:
  - `test_walks_follow_edges`: every consecutive pair in every walk is an edge; walks per node = 10, length ≤ 40.
  - `test_walks_weighted`: node with neighbours weight 9 and 1 → the heavy one in 0.85-0.95 of 2,000 first steps.
  - `test_walks_deterministic`: same seed → identical walks.
  - `test_skipgram_deterministic`: two trainings on a 30-node toy graph → `np.allclose` vectors.
  - `test_two_clusters`: two dense 10-node clusters joined by one weak edge → for both methods mean within-cluster cosine > mean between-cluster cosine + 0.2.
- [ ] **Step 2: Run** `$PY bench/graph/selftest_embed.py` → FAIL.
- [ ] **Step 3: Implement**; each stage writes its `.npy` and skips when present.
- [ ] **Step 4: Run** the four stages (one call each); selftest → PASS.
- [ ] **Step 5: Commit** `feat(graph): node2vec and PPMI-SVD item embeddings`.

**Acceptance:** all four matrices shape `(nodes, 32)`; `*_all` has no zero row; rerunning a stage on a fresh output reproduces it byte-identically (determinism check printed).
**Expected runtime:** walks ~20 s, skip-gram ~40-90 s per graph, SVD < 10 s each.
**cv-metrics row:** `| <date> | G4 Graph embeddings | Item embeddings | node2vec <walks> walks (10 x 40), 32-d, <s> s train / <s> s all; PPMI-SVD 32-d <s> s; train graph <e> edges, <z> nodes without a train edge | bench/graph/embed.py |`

**Bạn kiểm tra:**
- Đọc `embed.py`: tham số đúng brief (10 walk × 40 bước, window 5, 32 chiều, seed 7, 1 worker).
- Log in "deterministic: identical" khi chạy lại.

### Task G5: Time-split AUC, method choice, p10/p25, fallback

**Files:**
- Modify: `bench/graph/embed.py` (stages `auc`, `final`), `bench/graph/selftest_embed.py`
- Writes: `.cache/graph/emb/auc_report.md`, `.cache/graph/emb/choice.json`, `.cache/graph/emb/vectors.json`

**Interfaces:**
- `auc(pos: list[float], neg: list[float]) -> float` (Mann-Whitney; ties count 0.5)
- `fallback_vectors(vecs: np.ndarray, ids: list[int], items: dict[int, dict], missing: list[int]) -> dict[int, np.ndarray]` (mean of vectors with the same `ptype` + `colour_group`; else same `ptype`; else same role + gender; re-normalised)
- Eval set: positives = `test_pairs` that are not `train_edges`; negatives = uniformly random complementary same-gender node pairs, not in `test_pairs`, same count as positives, `random.Random(20261206)`; score = cosine of `*_train` vectors (fallback vector for nodes without a train edge). Report AUC overall, on pairs where both nodes have train vectors, and on pairs with ≥ 1 fallback node; bootstrap 95% CI over pairs (1,000, seed 7) for each method and for the difference.
- Choice rule (P1 phase review 2026-12-06: 53% of positives touch a node with no train edge, so "overall" mostly measures fallback vectors): the method choice and the 0.60 floor use the AUC on pairs where **both** nodes have train vectors; "overall" and "with a fallback node" are reported as reference only. Higher both-trained AUC wins; if the difference is < 0.01, choose SVD (deterministic, no gensim, simpler to explain).
- Produces `choice.json` `{"method", "auc": {...}, "p10", "p25", "test_p10", "test_p25"}` where `p10`/`p25` = 10th/25th percentile of the chosen method's `*_all` cosine over all `network.json` edges (the deployed vector space); `test_p10/25` = same percentiles of the train vectors over the eval positives (reference only). `vectors.json` = `{code: [32 floats rounded to 5 decimals]}` of the chosen `*_all` matrix.

- [ ] **Step 1: Failing tests**: `test_auc_perfect` (1.0), `test_auc_reversed` (0.0), `test_auc_ties` (0.5); `test_fallback_prefers_type_colour` (toy items); `test_negatives_disjoint_from_positives`; `test_percentiles` (`p10 <= p25`, numpy linear method).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** stages `auc` (both methods) and `final` (choice, thresholds, `vectors.json`).
- [ ] **Step 4: Run** `$PY bench/graph/embed.py auc` then `final`; selftest → PASS.
- [ ] **Step 5: Commit** `feat(graph): time-split AUC, thresholds and fallback vectors`.

**Acceptance:** AUC of the chosen method ≥ 0.60 on the both-trained pairs (sanity floor; below → stop and ask, the graph would not carry tone); positives count reported; `p10 < p25`.
**Expected runtime:** < 30 s.
**cv-metrics row:** `| <date> | G5 Embedding choice | Time-split link AUC (train < 2020-06-24, positives = new co-purchased pairs after it, negatives = random valid same-gender pairs) | node2vec <auc> [<lo>, <hi>], PPMI-SVD <auc> [<lo>, <hi>] on <n> pairs; chosen <method>; cosine thresholds p10 <x>, p25 <y> | bench/graph/embed.py auc/final |`

**Bạn kiểm tra:**
- Mở `auc_report.md`: AUC của node2vec và SVD, phương pháp được chọn và lý do.
- Hai ngưỡng p10, p25 trong `choice.json` là số hợp lý (p10 nhỏ hơn p25).

**P2 gate:** Opus reviews the P2 diff; controller stops for the owner.

---

## Phase P3: Python reference of steps 5-8 + style chains + Jev/style prompts + cache + 20-base pilot

### Task G6: BM25 index (sqlite FTS5)

**Files:**
- Create: `bench/graph/bm25.py`, `bench/graph/selftest_bm25.py`
- Writes: `.cache/graph/fts.db`

**Interfaces:**
- `build_index(catalog: list[dict], path: Path) -> None`: `CREATE VIRTUAL TABLE products_fts USING fts5(title, body)`, rowid = code, `title` = name + product type, `body` = description + colour names (as `shared/search.ts`: lower-case, accents stripped, spaces collapsed).
- `fts_query(text: str) -> str`: words of `[a-z0-9]`, max 8, each a quoted phrase with `"` doubled, joined by ` OR ` (same rule as `worker/db/catalog.ts:62-64`); empty → `""`.
- `search(con, text: str, roles: list[str], gender: str, limit: int = 60) -> list[tuple[int, float]]`: `ORDER BY bm25(products_fts, 10, 1)`, filtered by role and gender through a joined `items(code, role, gender)` table; returns `(code, bm25)` best first; empty query → `[]`.

- [ ] **Step 1: Failing tests**: `test_fts5_available`; `test_title_weighs_more` (word in title of A, body of B → A first); `test_role_gender_filter`; `test_fts_injection_is_quoted` (`'coat" OR NEAR(a b) *'` and `'AND'` run without error); `test_empty_desc_row_indexes`; real-data check (when `catalog.json` exists): `search("winter coat padded", ["outer"], "women")` top 10 all have role outer.
- [ ] **Step 2: Run** `$PY bench/graph/selftest_bm25.py` → FAIL. **Step 3: Implement.** **Step 4:** `$PY bench/graph/bm25.py build` → PASS.
- [ ] **Step 5: Commit** `feat(graph): BM25 index over the English catalog`.

**Acceptance:** index rows = catalog size; 5 printed sample queries ("winter coat", "linen shorts", "black blazer", "wool jumper", "denim jacket") with top-5 names in the report.
**Expected runtime:** build < 10 s, query < 5 ms.
**cv-metrics row:** `| <date> | G6 Graph BM25 | FTS5 index | <k> rows, build <s> s, median query <ms> ms; 5 sample queries top-5 role-correct <x>/25 | bench/graph/bm25.py |`

**Bạn kiểm tra:**
- Xem 5 truy vấn mẫu trong log: "winter coat" ra áo khoác mùa đông, "linen shorts" ra quần short linen.

### Task G7: Candidates per slot (steps 5-8)

**Files:**
- Create: `bench/graph/candidates.py`, `bench/graph/g_params.json`, `bench/graph/selftest_candidates.py`

**Interfaces:**
- Consumes: `catalog.json` (G3), `network.json` edges and `colour_pairs.json` (G2), `vectors.json` + `choice.json` (G5), `bm25.search` (G6).
- `g_params.json`:

```json
{"version": 1, "perSlot": 20, "neighbours": 5, "bm25Hits": 60, "outfits": 3, "descChars": 300,
 "styles": {"women": ["Smart casual", "Office", "Minimal", "Classic", "Relaxed weekend", "Sporty", "Streetwear", "Romantic", "Boho", "Evening out"],
            "men": ["Smart casual", "Office", "Minimal", "Classic", "Relaxed weekend", "Sporty", "Streetwear", "Outdoor"]},
 "style": {"url": "https://api.openai.com/v1/responses", "effort": "low", "timeoutS": 15},
 "jev": {"model": "typesafe/jev-1.14", "url": "https://openrouter.ai/api/alpha/decisions", "timeoutS": 15, "images": null},
 "colour": {"minLift": 1.0, "prior": 50}}
```

  Labels = the D6 lists with a capital first letter; a label is at once the enum value, the reason text and the voice tool value. `jev.images` stays `null` until the owner picks after G10; `g_run.py holdout` and the G12 freeze refuse `null`. The step-0 model is not in this file: `brain_model()` reads the voice brain's `BRAIN_MODEL` from `wrangler.jsonc`, so the two cannot drift.
- `Context = TypedDict`: `season: "spring"|"summer"|"autumn"|"winter"|None`, `occasion: str|None` (free English word), `budget: int|None` (max outfit total, US cents), `request: str|None` (e.g. "a winter coat"), `request_role: "top"|"bottom"|"dress"|"outer"|None`, `keywords: list[str]` (≤ 12, already expanded by the voice brain, e.g. winter → padded, wool, knit, coat, lined, puffer).
- `parse_context(raw: dict) -> Context` (validates enums and lengths; unknown keys dropped; keywords lower-cased, deduplicated).
- `parse_styles(raw: list[str], gender: str, params: dict) -> list[str]`: exactly 3 distinct labels of `params["styles"][gender]`, order kept (= rank); anything else (fewer, more, duplicate, wrong gender) → `ValueError` naming the valid labels.
- `brain_model(path: Path = <repo>/wrangler.jsonc) -> str`: the value of `"BRAIN_MODEL"` via one regex `"BRAIN_MODEL"\s*:\s*"([^"]+)"` over the file (no JSONC parser); not found → error.
- `resolve_colour(base: dict, colour: str | None) -> str`: `None` → the base's first colour name; otherwise a case-insensitive match among the base's colours; no match → `ValueError` listing them.
- `context_key(base: int, colour: str, ctx: Context, styles: list[str] | None, images: bool) -> str` (sha256 of canonical JSON `{"base", "colour" (resolved), "ctx", "styles" (rank order; null = picked by step 0), "img": images, "v": g_params.version}`); `style_key(base: int, colour: str, ctx: Context) -> str` (sha256 of `{"base", "colour", "ctx", "model": brain_model(), "v"}`; the step-0 cache, shared by both pilot modes).
- `slots_for(base: dict) -> tuple[list[str], list[str] | None, bool]` = (core roles, next roles or None, next optional): top → `["bottom"]`, `["outer"]`, True; bottom → `["top"]`, `["outer"]`, True; dress → `["outer"]`, None; outer → women `["top","dress"]`, men `["top"]`, next `["bottom"]` (only when the core is a top), False.
- `slot_candidates(base: dict, colour: str, roles: list[str], ctx: Context, data: Data) -> list[Cand]`, `Cand = {"code", "cos", "src": "neighbour"|"bm25"|"near"|"fallback", "band": "ok"|"low", "colour": str, "colour_src": "lift"|"top"}`:
  1. pool = catalog items with `gender == base.gender`, `role in roles`, `code != base.code`, and `price <= budget - base.price` when a budget is given;
  2. explicit = `ctx.request_role in roles` or `ctx.keywords` non-empty; query = request (only when `request_role in roles`) + keywords;
  3. neighbours = base's network neighbours in the pool by `w` desc, max 5; when explicit, only neighbours that are BM25 hits;
  4. explicit: hits = `search(query, roles, gender, 60)` ∩ pool, ranked by `cos` to the base, **no distance drop**; if < 20, top up with the no-request ranking below;
  5. no request: drop `cos < p10`; rank `cos >= p25` (band ok) first, then `p10 <= cos < p25` (band low), each by `cos` desc;
  6. if the result is empty, return the 20 nearest of the pool with `src = "fallback"` (never an empty slot while the pool is non-empty);
  7. output = neighbours, then the ranking, deduplicated, cut at 20;
  8. each output candidate gets `colour`, `colour_src` = `pick_colour(c, base, colour, data)`; a round-2 list stays shared by the 3 chains (same codes), but its colours are set per chain with the chain's core (G9).
- `pick_colour(cand: dict, base: dict, base_colour: str, data: Data, core: dict | None = None, core_colour: str | None = None) -> tuple[str, str]`: for each of the candidate's catalog colours, score = the shrunk lift `(n_ab + a)/(E_ab + a)` with `E_ab = n_ab/lift` and `a = colour.prior` (owner 2026-12-06: rank by a shrunk score, not raw lift, so rare colours such as Silver or Other Red do not win on a few baskets; `colour_pairs.json` entries are `[n_ab, lift, w]`) of the pair in `pairs[f"{gender}|{base.role}|{cand.role}"][base_colour]`, or, when `core` is given (round 2), the arithmetic mean of that lift and the lift in `pairs[f"{gender}|{core.role}|{cand.role}"][core_colour]`; if only one of the two pairs is in the table, that one; colours with neither pair are skipped (pairs under the floor are not in the table). The best score wins if `>= colour.minLift` (ties: higher colour `n`) → `(colour, "lift")`; else the candidate's catalog colour with the highest `n` (= its first colour) → `(colour, "top")`. Deterministic, so `context_key` needs no extra field. Lift tends to favour same-colour pairs: G12 watches `flat_monotone`.
- `Data` = loaded once: `load_data(cache: Path) -> Data` (catalog by code, neighbours dict, vectors, p10, p25, fts connection, colour pairs). **p10/p25 here = `choice.json` `test_p10`/`test_p25` (out-of-sample, 0.331/0.445)**, not the in-sample `p10`/`p25` (0.484/0.567): P2 phase review measured that the in-sample p10 drops 45.5% of good unseen pairs (test_p10 drops 17.5%).
- A dress base's only slot is `outer`, asked with the "no layer needed" option (G9).

- [ ] **Step 1: Failing tests** (toy catalog of ~40 items with hand vectors; plus real-data checks when `.cache/graph` exists):
  - `test_slots`: the four base roles return the table above; men's outer has no dress.
  - `test_same_gender_complementary`: every candidate has the base's gender and a slot role; base never included.
  - `test_no_request_drops_below_p10`: no `cos < p10` among non-neighbour, non-fallback candidates; every band-low item comes after every band-ok item.
  - `test_explicit_request_keeps_far_items`: request "winter coat" (`request_role` outer) for a summer top whose matching coats all have `cos < p10` → those coats are returned, sorted by `cos` desc.
  - `test_no_request_never_empty`: base whose pool has every `cos < p10` → 20 items with `src == "fallback"`.
  - `test_neighbours_always_in`: up to 5 graph neighbours present even when below p10 (no request).
  - `test_budget_filter`: no candidate with `price > budget - base.price`.
  - `test_context_key_stable`: keyword order does not change the key; a different season, colour, style list, style order or `images` does; `styles=None` differs from any given list.
  - `test_parse_context_rejects`: season "monsoon" → ValueError; 13 keywords → trimmed to 12.
  - `test_parse_styles`: men + "Boho" → ValueError; 2 or 4 labels → ValueError; a duplicate → ValueError; 3 valid labels → same list, same order.
  - `test_brain_model_from_wrangler`: a toy JSONC with comments → its value; the real `wrangler.jsonc` → non-empty.
  - `test_resolve_colour`: `None` → first colour; `"black"` matches `"Black"`; an unknown colour → ValueError listing the base's colours.
  - `test_g_params_styles`: women 10, men 8, labels unique and non-empty.
  - `test_pick_colour` (toy pair table): the available colour with the highest shrunk lift wins (a rare colour with a higher raw lift but few baskets loses to a common colour with more evidence); no pair passing → the most-sold colour; changing the base colour flips the pick; with a core: the mean of the two lifts decides; only the core pair present → that lift alone; neither pair → most-sold.
- [ ] **Step 2: Run** `$PY bench/graph/selftest_candidates.py` → FAIL. **Step 3: Implement.** **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(graph): slot candidates with the distance rule`.

**Acceptance:** over all catalog bases with no context: share of slots with 20 candidates, share needing fallback, share of candidate colours decided by lift vs most-sold fallback, median per-request time (target < 50 ms in Python), printed by `$PY bench/graph/candidates.py stats`.
**Expected runtime:** stats over ~6k bases < 120 s (use `--limit` / `--budget` to stay under 150 s).
**cv-metrics row:** `| <date> | G7 Graph candidates | Candidate slots, no context, all bases | slots with 20 candidates <pct>%, fallback slots <pct>%, candidate colours by lift <pct>% / most-sold <pct>%, neighbours per slot median <x>, <ms> ms per request | bench/graph/candidates.py stats |`

**Bạn kiểm tra:**
- Đọc `slot_candidates`: có yêu cầu rõ ("winter coat") thì không bỏ món ở xa; không yêu cầu thì bỏ món dưới p10.
- Xem `stats`: tỉ lệ slot phải dùng fallback có nhỏ không; bao nhiêu % màu của món phối được chọn theo lift (còn lại theo màu bán chạy nhất).
- Mở `g_params.json`: danh sách style (nữ 10, nam 8) đúng ý bạn chưa; muốn sửa thì sửa ở đây trước khi freeze (G12).

### Task G8: Jev styling prompt, style pick, client, mock, cache

**Files:**
- Create: `bench/graph/jev.py` (Jev and the step-0 style call share one HTTP client, so both live here), `bench/graph/selftest_jev.py`

**Interfaces:**
- **VERIFY before coding** (as G15 does for wrangler): read the OpenRouter Decisions docs for `choice` questions and write in the ledger the exact request field for the options (list or map, maximum count, where option text may live), the response path of the per-option probabilities, and `usage.cost`. Only `choice_question()` and `parse_choice()` encode that shape; change them if the docs differ from the reading below. Also VERIFY on the OpenAI docs that the Responses API takes an `input_image` data URL and a strict `text.format` `json_schema` with `enum` for the `BRAIN_MODEL` model. Stop and ask the owner if `choice` is not offered for `typesafe/jev-1.14`, or caps options below 21 or images per request below 22 (Open question 17).
- `STYLE_GUIDE: str` (see draft below), `item_text(it: dict, colour: str | None = None, desc_chars: int = 300) -> str` = `"{name} | {ptype} | {role} | {gender} | colour: {colour, default the first colour name} | section: {section} | {desc[:300]}"`; `combo_text(pairs: list[tuple[dict, str | None]]) -> str` = `item_text(it, colour)` of each pair joined by `" + "`. The base uses the resolved request colour; each candidate uses its `pick_colour` colour `c["colour"]` (Open question 20).
- `ctx_text(ctx) -> str`: e.g. `"season: winter; occasion: work; request: a winter coat"`, or `"no context given: assume the season and occasion the base item is made for"`.
- `photo_part(it: dict, colour: str | None = None) -> dict | None` = `{"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,..."}}` from the Jev JPEG of that colour (default the first) in `.cache/graph/jev/` (same shape as `worker/lib/rerank.ts` `photo()`); `None` when the file is missing (counted in the report).
- `choice_question(instructions: str, option_ids: list[str]) -> dict` = `{"type": "choice", "instructions": instructions, "options": option_ids}` (our reading; VERIFY).
- `core_body(base: dict, colour: str, ctx: Context, style: str, cands: list[dict], images: bool, allow_none: bool = False) -> dict` → `{"model", "state": {"guide": STYLE_GUIDE, "context": ctx_text(ctx), "base": {"details": item_text(base, colour), "photo": photo_part(base, colour)}, "options": {"o<code>": {"details": combo_text([(base, colour), (c, c["colour"])]), "photo": photo_part(c, c["colour"])}}}, "questions": {"pick": choice_question(CORE_Q.format(style=style), option_ids)}}`. `photo` keys only when `images` (the base photo once, in `state.base`). `state` is identical for the 3 styles; only the instructions differ. `allow_none` (dress bases) adds option `none` = `{"details": item_text(base, colour) + " | worn alone: no layer needed"}`.
- `layer_body(base: dict, colour: str, core: dict, ctx: Context, style: str, cands: list[dict], allow_none: bool, images: bool) -> dict` → same shape plus `state.core` (in its picked colour); options `o<code>` = `combo_text([(base, colour), (core, core["colour"]), (c, c["colour"])])`; option `none` = `{"details": combo_text([(base, colour), (core, core["colour"])]) + " | worn as is: no layer needed"}` iff `allow_none` (Open question 16).
- Question texts (exact; `{style}` = the label):
  - `CORE_Q`: `"Following state.guide, which option in state.options is the best {style} outfit for state.context? Each option is a whole outfit built on state.base."`
  - `LAYER_Q`: `"Following state.guide, which option in state.options best finishes a {style} outfit for state.context? Each option is a whole outfit: state.base and state.core plus one more piece, or as they are when the option says no layer is needed."`
- `parse_choice(resp: dict, option_ids: list[str], qid: str = "pick") -> dict[str, float]` (our reading: `resp["answers"][qid]["choice"]` = `{option_id: p}`; VERIFY); missing answers or an option id without a probability → `JevError("malformed")`.
- `post_json(url: str, body: dict, key: str, timeout_s: float) -> tuple[dict, float]` = (JSON, seconds), shared by both clients: `Authorization: Bearer <key>`; one attempt, no retry (Open question 21); any non-2xx, timeout or invalid JSON → `JevError(status, excerpt)` with the HTTP status (or `"timeout"` / `"invalid_json"`) and the first 200 characters of the response body, the key string redacted if it appears. Exceptions and logs never contain the key or the headers.
- `call(body: dict, key: str, timeout_s: float, url: str = <jev.url>) -> tuple[dict[str, float], float | None, float]` = (`{option_id: P}`, cost, seconds).
- **Step 0:** `STYLE_Q = "You are a stylist. From the allowed styles, rank the three that best suit an outfit built around this item for the given context (first = best). With no context, use the occasion the item is clearly made for."`; `style_schema(labels: list[str]) -> dict` = strict object with required string fields `first`, `second`, `third`, each `{"type": "string", "enum": labels}`, `additionalProperties: false`; `style_body(base: dict, colour: str, ctx: Context, labels: list[str], cfg: dict, model: str) -> dict` = `{"model": model (= brain_model()), "input": [{"role": "user", "content": [{"type": "input_text", "text": STYLE_Q + "\nItem: " + item_text(base, colour) + "\nContext: " + ctx_text(ctx)}, {"type": "input_image", "image_url": <data URL of the JPEG of the base in that colour>}]}], "text": {"format": {"type": "json_schema", "name": "style_pick", "strict": true, "schema": style_schema(labels)}}, "reasoning": {"effort": cfg["effort"]}, "store": false}` (the photo is always sent, D6; `jev.images` does not apply). `pick_styles(base, colour, ctx, labels, key, cfg, model, url=<style.url>) -> tuple[list[str], dict, float]` = (3 labels in rank order, `usage`, seconds) via `post_json`; reads the JSON text of the `output_text` part of `output` (VERIFY); invalid JSON, a value outside `labels`, a duplicate or a missing field → `JevError("malformed")` (no fill, no retry; the Worker returns it as `STYLE_FAILED`).
- `MockJev(seed: int = 7, none_p: float | None = None)` with the same `call` signature: option weight = crc32 of `(instructions, option id, seed)` → [0, 1), normalised to sum 1 (so the 3 styles differ); `none_p` forces the `none` probability. `MockStyler(seed: int = 7)` with the `pick_styles` signature: the 3 labels with the smallest crc32 of `f"{seed}-{base code}-{label}"`.
- Caches: `cache_get(kind: str, key: str) -> dict | None`, `cache_put(kind: str, key: str, value: dict) -> None`; `kind` `"jev"` = a whole recommendation (`.cache/graph/jev_cache/<key>.json`), `"style"` = a step-0 pick (`.cache/graph/style_cache/<key>.json`); write tmp then rename; never written for a failed request.

**STYLE_GUIDE draft** (implementer may tighten wording; content fixed; must not reuse sentences of `bench/reco/judge_export.py` `INSTR_COMBO`):

```
You are a personal stylist for an H&M-style store with Northern-European customers and seasons.
Judge a combination as clothes worn together by one person on one day.
Season and warmth: the pieces should suit the same weather. Heavy, padded, wool or lined pieces belong to cold months; linen, sleeveless, cropped and thin jersey pieces to warm months. A light layer can bridge spring and autumn.
Formality: casual, smart and dressed-up pieces should sit at the same level, or differ by one step only on purpose (a blazer over a tee works; a gym top under a tailored coat does not).
Colour: a calm palette reads best: neutrals with at most one accent, tonal shades of one colour, or two colours that clearly belong together. Avoid two loud colours or two busy prints.
Occasion: every piece should fit the occasion in the context; with no context, use the occasion the base item is clearly made for.
Proportions: balance volume (wide with fitted, long with short); avoid two pieces that fight for attention at the same place (two ruffled hems, two big collars, a tie belt over a wrap).
A matching set from the same line is a valid outfit.
The style named in the question is the look to aim for; within it, judge each option as a whole outfit and do not prefer a piece because it is common or unusual.
```

- [ ] **Step 1: Failing tests**: `test_core_body_questions` (one `pick` question of type `choice`; 20 options with unique ids, every id a `state.options` key; `state` identical for 3 styles, instructions differ); `test_layer_none_option` (`none` present iff `allow_none`, in both bodies); `test_images_only_when_enabled` (`images=False` → no `photo` key; `True` → `data:image/jpeg;base64,` parts, base photo once); `test_base_colour_used` (a second colour of the base → its name in `state.base.details` and its JPEG in the base photo, in the core, layer and style bodies; candidates use their `colour`); `test_guide_not_judge_rubric` (no 8-word shingle shared between `STYLE_GUIDE` and `INSTR_COMBO`, both lower-cased); `test_parse_choice_malformed` (an option id without a probability → `JevError`); `test_style_schema_enum` (enum = the gender's list; the men's body has no "Boho"); `test_step0_duplicate_fails` (reply `Sporty, Sporty, Minimal` → `JevError("malformed")`, no fill); `test_call_fails_fast_with_status` (local `http.server` returning 429 with body `{"error": "rate limited"}` → `JevError` after exactly 1 request, status 429, excerpt contains "rate limited"; a 200 → parsed answers; run for `call` and `pick_styles`); `test_error_text_has_no_key` (key `"sk-test-SECRET"` absent from `str(exception)` and captured logs; both clients); `test_mock_deterministic` (both mocks); `test_cache_roundtrip_and_atomic` (both kinds).
- [ ] **Step 2: Run** `$PY bench/graph/selftest_jev.py` → FAIL. **Step 3: Implement** (`call` and `pick_styles` take a `url` parameter defaulting to `g_params.json` so tests hit the local server). **Step 4:** → PASS.
- [ ] **Step 5: Commit** `feat(graph): Jev choice prompt, style pick, client and cache`.

**Acceptance:** printed body sizes (bytes) of a 20-option core call and a layer call, text-only and with photos, and of a style call; token-free dry run `$PY bench/graph/jev.py --dry-run <base code>` prints the style body and the first core body (data URLs shortened to their length; no key read); the VERIFY findings are in the ledger.
**cv-metrics row:** `| <date> | G8 Jev prompt | Request size | core choice call 20 options = <bytes> B text / <bytes> B with photos, layer call <bytes> B / <bytes> B, style call <bytes> B; selftest <n> checks | bench/graph/jev.py --dry-run |`

**Bạn kiểm tra:**
- Đọc `STYLE_GUIDE`: có đủ mùa/độ ấm, độ trang trọng, màu, dịp, tỉ lệ; không chép rubric của GPT judge.
- Đọc 2 câu hỏi `choice`: mỗi lựa chọn là cả bộ đồ (base + 1 món), tên style nằm trong câu hỏi; có lựa chọn "no layer needed".
- Xem ghi chú VERIFY trong ledger (dạng request/response của `choice` theo docs OpenRouter, giới hạn số lựa chọn và số ảnh).
- Chạy `--dry-run` xem body gửi đi; không có key trong bất kỳ log nào.

### Task G9: Style chains (step 0 + 3 Jev chains) + `g_run.py` mock run

**Files:**
- Create: `bench/graph/assemble.py`, `bench/graph/g_run.py`, `bench/graph/selftest_assemble.py`

**Interfaces:**
- `Outfit = {"items": [{"code", "role", "colour"}], "style": str, "rank": int, "core": int | None, "layer": int | None, "p_core": float, "p_layer": float | None, "dup": bool, "reason": str}` (`rank` 1..3 = style rank = display position; `core` is None on a dress base, whose pick is in `layer`; `layer` None = "no layer needed"; `dup` = the chain took a lower option because an earlier chain had the item; item `colour` = the resolved request colour for the base, the `pick_colour` colour for the others).
- `recommend(base: int, ctx: Context, data: Data, jev, styler, params: dict, colour: str | None = None, styles: list[str] | None = None, images: bool = False) -> dict` = `{"key", "styles", "styles_src": "given"|"step0"|"step0_cache", "outfits": list[Outfit], "rounds": [{"name": "style"|"core"|"layer", "calls", "seconds"}], "cost", "style_usage", "seconds", "dups": {"core": int, "layer": int}, "slots": {...counts}}`:
  - **Colour:** `colour = resolve_colour(base, colour)` first; every body and key below uses it.
  - **Step 0:** given `styles` (voice path; exactly 3, `parse_styles`) are used as is and step 0 is skipped; none → `styler.pick_styles`, cached by `style_key(base, colour, ctx)`.
  - **Round 1** (3 calls in parallel, `ThreadPoolExecutor(3)`): `core_body` per style on the core slot's ≤ 20 candidates (computed once, shared). Dress base: the slot is `outer` with `allow_none=True`, and it is the only round.
  - **Duplicate rule** (after round 1, and again after round 2): chains in style-rank order; each takes its highest-probability option not taken by an earlier chain (ties: higher `cos`); `none` may repeat, except on a dress base (two `none` picks would be the same outfit, Open question 16). A chain with no free option drops out (fewer outfits). No extra call.
  - **Round 2** (in parallel, one call per chain whose core needs a next slot): `layer_body` on the next slot's ≤ 20 candidates (computed once per base, against the base, shared by the chains; each chain sets their colours with `pick_colour(c, base, colour, data, core, core_colour)`), `allow_none` = next slot optional. Skipped for dress bases and for outer bases whose core is a dress; an outer base with a top core gets a required bottom (no `none`).
  - Order = style rank. `reason` = `"Matching set"` (any pair flagged `is_set`), else the style label.
  - Cache by `context_key(base, colour, ctx, styles if given else None, images)`; a hit makes no call (neither step 0 nor Jev).
- `g_run.py pilot|holdout [--mock|--live] [--images 0|1|both] [--limit N] [--bases FILE]`: live reads `OPENROUTER_API_KEY` and `OPENAI_API_KEY` from the environment only (exit 2 with a message naming the missing variable; values never echoed); the run stops at the first failed request (Jev or step 0): the failure (request id, call, HTTP status, body excerpt) goes to `report.md` and the log, exit code 3; finished requests stay cached, so a rerun after the fix redoes only the rest; `pilot` defaults to `--images both`; `holdout` uses the frozen `jev.images` and refuses `null`; writes `.cache/graph/<run>/results.jsonl` and `<run>/report.md` (per request and mode: seconds per round (style, core, layer), total seconds, Jev calls, style call (0 on a cache hit), Jev cost (USD), style tokens; outfit count; duplicate resolutions (core / layer) and the probability they gave up; "no layer" picks; empty/fallback slots; candidate colours by lift / most-sold; missing photos; per mode: median/p90 latency, total and per-request cost, share of requests with 3 distinct outfits, duplicate rate).
- Pilot bases: `select_pilot(cat, seed=20261211) -> list[int]` = 20 bases stratified women top 4 / bottom 4 / dress 3 / outer 3, men top 2 / bottom 2 / outer 2, hash-ordered by `md5(f"{seed}-{code}")`.

- [ ] **Step 1: Failing tests** with `MockJev` + `MockStyler`: `test_three_distinct_cores`; `test_duplicate_takes_next_option` (all 3 chains rank the same core first → chains 2 and 3 take their own next-highest, `dup` True, no extra call; same for outers in round 2); `test_none_option_gives_no_layer` (`none_p = 0.99` → no layer in all 3 outfits of a top base); `test_dress_base_none_once`; `test_short_candidate_list` (2 core candidates → 2 outfits, no crash); `test_dress_base_one_round` (3 Jev calls); `test_outer_base_bottom_required` (top core → has a bottom, no `none` option offered); `test_round2_colours_per_chain` (two chains whose cores differ in colour → same round-2 codes, colours follow each core where the toy table says so); `test_given_styles_skip_step0` (styler not called; key differs from the step-0 run); `test_colour_flows_through` (a second colour → different key, its name in every Jev body and the style body, base item `colour` in the outfits); `test_run_stops_on_first_error` (mock raising `JevError(500, ...)` on request 3 → 2 results written, the report names the failure, exit 3; same for a `MockStyler` returning a duplicate style, which is the `test_step0_duplicate_fails` case end to end); `test_deterministic`; `test_cache_hit_makes_no_call`; `test_reasons_fixed_copy` (every reason is a label of the base gender's list or "Matching set").
- [ ] **Step 2: Run** `$PY bench/graph/selftest_assemble.py` → FAIL. **Step 3: Implement** `assemble.py` and `g_run.py`. **Step 4:** → PASS; then `$PY bench/graph/g_run.py pilot --mock` → report written, 20 bases, both modes.
- [ ] **Step 5: Commit** `feat(graph): style-led Jev outfit chains (Python reference)`.

**Acceptance (mock):** 20/20 bases produce 3 outfits (fewer only with a short slot, counted); per request 1 style call (0 on a cache hit) + 3 core calls + ≤ 3 layer calls (≤ 6 Jev); no rule violation in the report's checks (duplicate cores 0, duplicate outers 0).
**Expected runtime:** mock pilot < 10 s.
**cv-metrics row:** `| <date> | G9 Graph assembly (mock) | Rule checks on 20 pilot bases with a mock Jev and mock step 0 | outfits per base <mean>, 3-outfit bases <x>/20, Jev calls per request <mean> (max 6), duplicate resolutions core <a> / layer <b>, duplicate items 0; selftest <n> checks | bench/graph/g_run.py pilot --mock |`

**Bạn kiểm tra:**
- Đọc `assemble.py`: bước 0 chọn 3 style; 3 chuỗi chạy song song (core, rồi áo khoác hoặc quần); trùng món thì chuỗi sau lấy lựa chọn có xác suất cao kế tiếp, không gọi thêm; có lựa chọn "không cần áo khoác".
- Mở `.cache/graph/pilot/report.md` (bản mock) xem bảng có đủ cột cho cả 2 chế độ (chỉ chữ / chữ + ảnh).

### Task G10: 20-base Jev pilot, text-only vs text + photo (owner runs)

**Files:**
- Create: `bench/graph/pilot_contexts.json`, `bench/graph/run_jev.cmd`
- Modify: `bench/graph/g_params.json` (`jev.images`, after the owner's pick)
- Writes (owner run): `.cache/graph/pilot/results.jsonl`, `.cache/graph/pilot/report.md`, `.cache/graph/jev_run.log`, `.cache/graph/jev_cache/`, `.cache/graph/style_cache/`

**Interfaces:**
- `pilot_contexts.json`: `{"none": {}, "contexts": {"<base code>": {"season": "winter", "request": "a winter coat", "request_role": "outer", "keywords": ["padded", "wool", "knit", "coat", "lined", "puffer"]}, ...}}` for 10 of the 20 pilot bases (5 season + request, 3 occasion "work" with keywords `["tailored", "blazer", "shirt", "trousers", "smart"]`, 2 budget-only). The pilot runs 30 requests (20 with no context + these 10) in each Jev mode (text-only, text + photos) = 60 requests, one at a time (latency is not shared), the two modes interleaved per request. Step 0 runs once per (base, context) = 30 style calls; the second mode reads it from the style cache, so the modes differ only in the photos. Jev calls ≤ 60 × 6 = 360. Base colour: each base's first colour, unless its context entry names one with an optional `"colour"` key (read by `g_run.py`, passed to `recommend` as `colour`, not part of `Context`); 2 of the 10 entries name a non-first colour, to exercise the path.
- `run_jev.cmd` (tracked; no key inside; one window needs both keys, decided in Open question 10):

```bat
@echo off
REM Double-click: live step-0 style + Jev runs for the graph recommender. Default: pilot. Other: run_jev.cmd holdout
REM Reads OPENROUTER_API_KEY and OPENAI_API_KEY from .dev.vars into this window only; keys are never printed or logged.
cd /d "%~dp0..\.."
set "RUN=%~1"
if "%RUN%"=="" set "RUN=pilot"
for /f "usebackq eol=# tokens=1,* delims==" %%a in (".dev.vars") do (
  if "%%a"=="OPENROUTER_API_KEY" set "OPENROUTER_API_KEY=%%~b"
  if "%%a"=="OPENAI_API_KEY" set "OPENAI_API_KEY=%%~b"
)
if not defined OPENROUTER_API_KEY (echo OPENROUTER_API_KEY missing in .dev.vars & pause & exit /b 1)
if not defined OPENAI_API_KEY (echo OPENAI_API_KEY missing in .dev.vars & pause & exit /b 1)
set PYTHONIOENCODING=utf-8
echo === START %RUN% %date% %time% >> .cache\graph\jev_run.log
uv run --no-project --python 3.12 --with numpy python -B -I bench\graph\g_run.py %RUN% --live >> .cache\graph\jev_run.log 2>&1
echo === exit %errorlevel% %date% %time% >> .cache\graph\jev_run.log
echo Done. See .cache\graph\%RUN%\report.md
pause
```

- [ ] **Step 1:** Write `pilot_contexts.json` and `run_jev.cmd`; extend `g_run.py pilot` to the 60 requests; `$PY bench/graph/g_run.py pilot --mock` → 60 requests (30 per mode) in the report.
- [ ] **Step 2: Owner runs** `bench\graph\run_jev.cmd` (double-click). Stop and wait for the owner's message.
- [ ] **Step 3:** Agent reads `.cache/graph/pilot/report.md` and `jev_run.log` (no key in them), checks 3 outfits per context type in each mode by eye (names + style labels), writes the cv-metrics row and a short mode comparison (cost, latency, duplicate rate, by-eye notes).
- [ ] **Step 4: Owner picks the mode** (stop; the owner answers "text" or "photos"). Agent sets `jev.images` (`false` / `true`) in `g_params.json` and writes the decision in the ledger; it is frozen in G12.
- [ ] **Step 5: Commit** `feat(graph): Jev pilot runner, contexts and image mode`.

**Acceptance (measure, not a gate), per mode:** median request latency (target < 5 s cold, 3 rounds incl. step 0; the step-0 share reported, since the voice path skips it), p90; a repeat of 5 cached requests < 0.1 s; calls per request (1 style + ≤ 6 Jev); Jev cost per request (USD from `usage.cost`) and style tokens per request; duplicate rate (share of requests with ≥ 1 duplicate resolution) and how often the probability fallback was used; share of requests with 3 distinct outfits (flag if < 90%); missing photos (photo mode); share of candidate colours decided by lift; the run completes without a stop (a stop → the agent reads the status and excerpt, the owner reruns after the fix; cached requests are free); with a winter request, ≥ 1 coat-like outer in most outfits that have an outer. If the 3 outfits of a base look too similar, say so (D6: split candidates per style only then).
**Expected runtime:** owner ~5-10 min (60 requests at ~4-6 s + 30 style calls; estimate).
**cv-metrics row:** `| <date> | G10 Jev pilot | 20 bases, 30 requests (20 no context, 10 with context) x 2 modes, step 0 <BRAIN_MODEL>, typesafe/jev-1.14 choice via OpenRouter Decisions | text: median <s> s / p90 <s> s (style <s>, core <s>, layer <s>), <usd> USD/request, duplicates <pct>% (<n> fallbacks), 3-outfit <x>/30; text+photo: median <s> s / p90 <s> s, <usd> USD/request, duplicates <pct>% (<n>), 3-outfit <x>/30; colours by lift <pct>%; step 0 <tok> tokens/request; cached <ms> ms; stops <f>; owner picked <mode> | bench/graph/run_jev.cmd -> g_run.py pilot --live |`

**Bạn kiểm tra:**
- Mở `.dev.vars` (chỉ bạn) kiểm tra có cả dòng `OPENROUTER_API_KEY=...` và `OPENAI_API_KEY=...`, rồi double-click `bench\graph\run_jev.cmd`.
- Mở `.cache\graph\pilot\report.md`: so 2 chế độ (chỉ chữ / chữ + ảnh): độ trễ trung vị (mục tiêu < 5 s), chi phí mỗi yêu cầu, tỉ lệ trùng, bao nhiêu yêu cầu đủ 3 bộ khác nhau.
- Xem vài bộ có ngữ cảnh "winter coat" và nhãn style của từng bộ có hợp không.
- Trả lời "text" hoặc "photos" để chốt `jev.images`.

**P3 gate:** Opus reviews the P3 diff + pilot report; controller stops for the owner.

---

## Phase P4: blind judge measurement of G

### Task G11: removed by owner 2026-12-06

P4 no longer compares with A1 (Owner overrides, round 2): `bench/graph/a1_adapter.py` and `bench/graph/selftest_a1g.py` are not built. The id stays so later task numbers do not change.

### Task G12: Pre-register the P4 evaluation + freeze (before any judge run)

**Files:**
- Create: `bench/graph/prereg_p4.md`, `bench/graph/judge_export_g.py` (`--freeze` only in this task)
- Writes: `.cache/graph/judge_g1/freeze.json`

**Content of `prereg_p4.md` (the agent writes it from this list; the owner approves the text before the freeze):**
1. **Question:** how wearable, defect-free, colour-harmonious, context-fitting and serendipitous are G's 3 outfits per base on the judge's absolute scales, and does G clear the go floors (item 7)?
2. **Arm:** `G` only = `assemble.recommend` with frozen `g_params.json` (incl. `jev.images`), live step 0 + live Jev, **no context**, base in its first colour (its best seller), candidates in their `pick_colour` colour. No A1 arm.
3. **Holdout:** 80 bases (Open question 1), seed `20261212`, strata women top 20 / bottom 17 / dress 12 / outer 12, men top 8 / bottom 6 / outer 5, drawn from the catalog in `md5(f"{seed}-{code}")` order, excluding the 20 pilot bases and any base looked at during development (listed). No condition on G having outfits (missing outfits are imputed).
4. **Judge:** `bench/reco/judge_gpt.mjs`, `gpt-6.2-sol`, effort medium, owner's Codex login, concurrency 1, 2 runs with different shuffles. Rubric = `INSTR_COMBO` with exactly two frame edits recorded in the freeze (Open question 6): "(Vietnamese customers, warm climate, H&M-style garments)" → "(Northern-European customers and seasons, H&M garments)" and "Names are given in Vietnamese and English; colours as a name and a hex code." → "Names and descriptions are given in English; colours as H&M colour names." Item line: `name | product type | role | gender | colour | section | price | description (≤ 200 chars)`. No reasons, style labels, scores or algorithm names in packets (`LEAK` check on everything except the description text).
5. **Packets:** one request per base with G's 3 outfits, shuffled with `Random(f"{seed}-{run}-{base}")`. Request id `"<base>"`.
6. **Unit and statistics:** the base; per-base value = mean over its shown outfits, then mean over the 2 runs; the reported value = mean over bases with a 95% percentile bootstrap CI over bases (2,000 resamples, seed 7; `judge_score.boot_diff` applied to the per-base values, it bootstraps a mean). Missing outfits (< 3): primary = mean of shown; empty = W 1, defect 1, novelty 1, colour 1, context 1, serendipity 0; page-fill view: every missing slot of 3 imputed the same way.
7. **Go floors (both must hold, in the primary and the page-fill view; then the owner decides go/no-go from the report; Open question 25):** wearability mean CI lower ≥ 3.70 **and** defect incidence CI upper ≤ 33.9%. Why: the reference numbers come from another catalog, so the floors are absolute: 3.70 = v3 on the A1 holdout, a "no worse than old production" floor, not calibrated (those packets mixed v3 and A1 outfits, ~4.3 per request: 130 per run over 30 requests, `.cache/reco/judge_h1/key.json`); 33.9% = A1's defect incidence 23.9% + 10 pp. The page-fill view equals the primary view when every base has 3 outfits.
8. **Reported (mean [95% CI]):** wearability, defect incidence and defects per 100 outfits by type, colour harmony, context fit, novelty, judge-serendipity (share of outfits with novelty ≥ 4 and wearability ≥ 4), run-to-run quadratic-weighted kappa, means and defect rate per style rank (1 / 2 / 3, report only); `flat_monotone` defects per 100 called out (lift tends to favour same-colour pairs); G's latency per round, Jev cost (USD) + step-0 tokens, duplicate-resolution rate, share of bases with 3 distinct outfits, share of candidate colours decided by lift.
9. **Reference row (not paired, not gated):** the A1 frozen holdout of 2026-12-05 (`docs/cv-metrics.md`, `.cache/reco/judge_h1/report.md`): wearability 4.13, defect incidence 23.9%, colour 4.53, context fit 4.34, novelty 3.17, judge-serendipity 31.1% (30 bases of the old 269-product catalog, 3 outfits each), with v3 from the same holdout (3.70, 48.3%) as the old production level; labelled "different catalog, not paired; packets mixed v3 and A1 outfits".
10. **Enrichment rule (decision 2):** a defect type is "frequent" when G shows ≥ 10 per 100 outfits of it; then propose the cheapest fix for that type only (e.g. `season_mismatch` → A1's keyword warmth rule; `formality_mismatch` → one offline Jev formality pass). Nothing is added in P4 itself.
11. No re-run on the same holdout, no parameter change after the freeze.
12. **Expected size:** 80 bases × 1 request × 2 runs = 160 judge requests; ≤ 240 outfits per run.

**Interfaces:**
- `judge_export_g.py --freeze [--seed 20261212]` writes `freeze.json` = `{"seed", "arms": ["G"], "holdout": {"bases", "strata", "excluded"}, "files_sha256": {g_params.json, candidates.py, jev.py, assemble.py, bm25.py, .cache/graph/emb/choice.json, .cache/graph/emb/vectors.json, .cache/graph/colour_pairs.json, judge_export_g.py, bench/reco/judge_score.py, prereg_p4.md}, "brain_model", "rubric_sha256", "item_line_example", "reference": {the item-9 numbers}}` and stops; it refuses while `g_params.json` `jev.images` is `null`. `brain_model` = the `BRAIN_MODEL` value at freeze time. Later modes refuse to run when any hash or `brain_model` differs (pattern of `judge_export.main_holdout`).
- `select_holdout(cat: list[dict], seed: int, exclude: set[int]) -> list[int]`.

- [ ] **Step 1: Failing tests** in `bench/graph/selftest_judge_g.py`: `test_holdout_strata` (counts per stratum exact; pilot bases excluded; deterministic); `test_freeze_detects_change` (temp copy of a frozen file edited → export refuses); `test_freeze_refuses_unset_images`.
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement** `select_holdout` + `--freeze`; write `prereg_p4.md`.
- [ ] **Step 4: Owner approves `prereg_p4.md`** (stop). Then `$PY bench/graph/judge_export_g.py --freeze` → prints the 80 bases and the freeze sha256.
- [ ] **Step 5: Commit** `docs(graph): pre-registered P4 protocol and freeze`.

**Acceptance:** `freeze.json` exists before any G holdout run or packet; its sha256 recorded in the ledger and the cv-metrics row.
**cv-metrics row:** `| <date> | G12 P4 pre-registration | Frozen protocol | 80 holdout bases (seed 20261212, strata 20/17/12/12 W + 8/6/5 M), G only, 3 outfits, jev.images <mode>, go floors: wearability CI lower >= 3.70 and defect incidence CI upper <= 33.9%; freeze sha256 <hash> | bench/graph/judge_export_g.py --freeze |`

**Bạn kiểm tra:**
- Đọc kỹ `bench/graph/prereg_p4.md` (80 base, chỉ đo G, 3 bộ mỗi base; sàn: wearability CI dưới ≥ 3.70 và tỉ lệ lỗi CI trên ≤ 33.9%; dòng A1 chỉ để tham chiếu) và trả lời "duyệt" trước khi freeze.
- Sau freeze: không sửa file nào trong danh sách hash nữa.

### Task G13: G arm on the holdout + blind export

**Files:**
- Modify: `bench/graph/g_run.py` (`holdout` reads bases from `freeze.json`), `bench/graph/judge_export_g.py` (export mode), `bench/graph/selftest_judge_g.py`
- Create: `bench/graph/run_judge_g1.cmd`
- Writes: `.cache/graph/holdout/results.jsonl` (owner run), `.cache/graph/judge_g1/{combo.jsonl, combo_r2.jsonl, packet.md, key.json}`

**Interfaces:**
- `build_requests(cat, bases, outfits: dict[int, list], run: int, seed: int) -> tuple[list[dict], dict]`: lines in the `judge_gpt.mjs` format `{"id": "<base>", "mode": "combo", "run", "instructions": INSTR_COMBO_G, "input", "schema_name": "outfit_ratings", "schema": judge_export.combo_schema(letters)}`; key `{"arms": ["G"], "page": 3, "seed", "bases", "combo": {run: {request_id: {letter: {"algos": ["G"], "items", "base", "positions": {"G": position}}}}}}` (the existing key shape, so `judge_score.combo_rows` reads it). Reuse `judge_export.letters`, `combo_schema`, `combo_signature`, `dumps`, `LEAK`.
- `run_judge_g1.cmd` = copy of `.cache/reco/judge_h1/run_h1.cmd` with `--dir .cache\graph\judge_g1` and log `.cache\graph\judge_g1\run.log`.

- [ ] **Step 1: Failing tests**: `test_one_request_per_base` (one request per base, ≤ 3 letters, each outfit once); `test_no_leak` (packets contain no algorithm names, reason strings, style labels or scores); `test_ids_unique`; `test_instr_edits_only` (`INSTR_COMBO_G` differs from `INSTR_COMBO` only in the two frozen sentences).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement**; `$PY bench/graph/g_run.py holdout --mock --limit 2` works (mock results go to `holdout_mock/`, never to `holdout/`).
- [ ] **Step 4: Owner runs** `bench\graph\run_jev.cmd holdout` (80 requests: 80 step-0 calls + ≤ 480 Jev calls; stops at the first failure, rerun after the fix). Stop and wait.
- [ ] **Step 5:** Agent runs `$PY bench/graph/judge_export_g.py --export` (verifies the freeze, reads `holdout/results.jsonl`, writes packets); prints outfits per run and page fill (of 3).
- [ ] **Step 6: Commit** `feat(graph): blind judge export for the graph recommender`.

**Acceptance:** 80/80 G requests succeeded (cached ones are free on a rerun); packets pass the leak check; 80 requests per run.
**Expected runtime:** owner run ~6-8 min (80 requests at ~4-6 s, estimate); export < 10 s.
**cv-metrics row:** `| <date> | G13 G arm on holdout | Live step 0 + Jev on 80 frozen bases, no context, jev.images <mode> | latency median <s> s / p90 <s> s, cost <usd> USD Jev + <tok> step-0 tokens total, 3-outfit bases <x>/80, duplicate resolutions in <pct>% of bases, candidate colours by lift <pct>%; <n> outfits per run in 80 requests | run_jev.cmd holdout, judge_export_g.py --export |`

**Bạn kiểm tra:**
- Double-click `bench\graph\run_jev.cmd holdout` (hoặc chạy trong cmd với tham số `holdout`).
- Mở `.cache\graph\judge_g1\packet.md`: không có tên thuật toán, không có lý do hay tên style, chỉ tên/màu/mô tả.

### Task G14: Judge runs + scoring + defect report

**Files:**
- Modify: `bench/reco/judge_score.py` (new `g` mode: when `key.json` has `"arms": ["G"]` and `"page": 3`)
- Writes: `.cache/graph/judge_g1/out/*.json` (owner run), `.cache/graph/judge_g1/report.md`

**Interfaces:**
- `g_rows(key, outputs) -> list[dict]` (one row per (run, request, letter) with base, position, ratings, defects).
- `g_base_values(rows, veto: bool) -> dict[int, dict]`; `g_summary(values) -> dict[metric, (mean, lo, hi)]` with the existing `boot_diff(per_base_values, n=2000, seed=7)`.
- `g_floors(summary, veto_summary) -> list[(criterion, ok, text)]` implementing `prereg_p4.md` item 7 exactly; `g_report(...) -> str` adds the item-8 tables (per style rank, duplicate resolutions, 3-distinct share and colour-by-lift share read from `holdout/results.jsonl`), the item-9 reference row with its label, and the item-10 enrichment line.
- Existing v1/v2/v3 and A1 modes unchanged (their outputs on the existing `.cache/reco/judge*` dirs stay byte-identical).

- [ ] **Step 1: Failing tests** in `bench/graph/selftest_judge_g.py` with synthetic outputs: `test_g_floors_pass` (wearability ~4.2, defects ~15% → both floors met); `test_g_floors_fail_on_wearability` (wearability CI lower 3.5 → not met); `test_imputation_for_empty_page`; `test_reference_row_labelled` (report shows the A1 row with "different catalog, not paired; packets mixed v3 and A1 outfits"); `test_old_modes_unchanged` (score the existing `.cache/reco/judge_h1` → same VERDICT text as `.cache/reco/judge_h1/report.md`, skipped if absent).
- [ ] **Step 2: Run** → FAIL. **Step 3: Implement.** **Step 4:** → PASS.
- [ ] **Step 5: Owner runs** `bench\graph\run_judge_g1.cmd` (run 1 then run 2). Stop and wait.
- [ ] **Step 6:** Agent runs `$PY bench/reco/judge_score.py --dir .cache/graph/judge_g1` → `report.md` with the absolute table and a `GO FLOORS: met | not met` line; writes the cv-metrics row and, per decision 2, the list of frequent defect types (≥ 10 per 100) with the proposed cheapest fix (proposal only).
- [ ] **Step 7: Commit** `feat(reco): absolute judge report for the graph recommender`.

**Acceptance:** 160/160 outputs parsed (re-run the cmd for missing ones; the runner is resumable); report contains the pre-registered table, the reference row and the `GO FLOORS` line.
**Expected runtime:** owner ~25 min (160 requests × ~8-10 s with 3 outfits each, concurrency 1; estimate); scoring < 5 s.
**cv-metrics row:** `| <date> | G14 Graph recommender, blind judge | 80 frozen bases, G only, 3 outfits, gpt-6.2-sol medium, 2 runs | wearability <x> [<lo>, <hi>]; defects <d>% [<lo>, <hi>]; colour <c> [<lo>, <hi>]; context <c> [<lo>, <hi>]; novelty <n> [<lo>, <hi>]; judge-serendipity <s>% [<lo>, <hi>]; kappa <k>; go floors <met/not met>; frequent defect types: <list>; reference A1 holdout 2026-12-05 (different catalog, not paired, packets mixed v3 and A1): W 4.13, defects 23.9% | run_judge_g1.cmd, judge_score.py --dir .cache/graph/judge_g1 |`

**Bạn kiểm tra:**
- Double-click `bench\graph\run_judge_g1.cmd` (cần đăng nhập Codex; ~25 phút).
- Mở `.cache\graph\judge_g1\report.md`: dòng `GO FLOORS`, bảng điểm tuyệt đối có CI, bảng lỗi theo loại, dòng tham chiếu A1 (khác catalog); quyết định có làm P5 không.

**P4 gate:** Opus reviews P4 + the report. **Go to P5 only if both go floors are met and the owner says go** (Open question 25).

---

## Phase P5 (only after the owner's go on P4): Worker/D1 port, 3-outfit grid UI, English UI/search/voice

P5 tasks are coarser; each still ends with tests, `npx vitest run`, `npx tsc -b`, a cv-metrics row and a stop. The graph pipeline replaces v1/v2 in the shop; the A1 Python reference and v1/v2 TS code are deleted only in G19 after the owner agrees (Open question 9).

### Task G15: D1 migration + English seed + R2 images

**Files:**
- Create: `migrations/0006_graph_catalog.sql` (products: `ptype TEXT`, `section TEXT`, `vec TEXT` (JSON 32 floats); tables `graph_edges(a INTEGER, b INTEGER, w REAL NOT NULL, n_ab INTEGER NOT NULL, is_set INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (a, b))`, `graph_pool(base_id INTEGER PRIMARY KEY, pool TEXT NOT NULL)` (JSON `{slot: [[code, cos, src]]}` = the no-context candidates of G7, precomputed), `outfit_cache(key TEXT PRIMARY KEY, base_id INTEGER NOT NULL, context TEXT NOT NULL, outfits TEXT NOT NULL, created_at TEXT NOT NULL)`, `color_pairs(gender TEXT, base_role TEXT, cand_role TEXT, base_color TEXT, cand_color TEXT, n_ab INTEGER NOT NULL, lift REAL NOT NULL, PRIMARY KEY (gender, base_role, cand_role, base_color, cand_color))` (from `colour_pairs.json`), `color_sales(product_id INTEGER, color TEXT, n INTEGER NOT NULL, PRIMARY KEY (product_id, color))` (per-colour basket counts, for the most-sold fallback)), `seed/graph_catalog.json` (generated from `.cache/graph/catalog.json` + vectors + pools + colour pairs, committed like `seed/catalog.json`), `bench/graph/export_seed.py`, `bench/graph/r2_local.mjs` (fills the LOCAL R2 bucket with the WebPs and the Jev JPEGs (keys `jev/g-<code>-<slug>.jpg`) through `getPlatformProxy()` from wrangler, persisted in `.wrangler/state`, in batches; **VERIFY** the API on the wrangler docs page before coding).
- Modify: `seed/build.ts` (read `graph_catalog.json`; English text in `name`/`description` (the `*_en` columns get the same text); categories from product type; sizes and stock as today; image URLs `/api/images/g-<code>-<slug>.webp`; writes `graph_edges`, `graph_pool`, `color_pairs`, `color_sales`, FTS rows with English `searchText`), `worker/test/seed.test.ts`, `worker/test/schema.test.ts`.
- Prices: `seed/build.ts` writes `price` = catalog USD cents; the old VND `CATEGORIES` price ranges are no longer used for the new catalog.
- Owner-run: remote R2 upload of `.cache/graph/img/` and `.cache/graph/jev/` (e.g. `rclone copy` with an R2 S3 token, or a wrangler loop) as part of the deploy task (Task 30 of the old plan). No `--remote` by agents.

**Checks:** `npx wrangler d1 migrations apply callmind --local`, `npx wrangler d1 execute callmind --local --file=seed/seed.sql`, `node bench/graph/r2_local.mjs` (resumable), `GET /api/images/g-...webp` 200 locally; `npx vitest run`, `npx tsc -b`. Record seed.sql size, rows per table, local seed time, image upload time.

**Bạn kiểm tra:** chạy `npm run dev`, mở vài trang sản phẩm thấy tên/mô tả tiếng Anh và ảnh tải từ `/api/images/...`; tự upload ảnh lên R2 thật khi deploy.

### Task G16: Worker outfit pipeline (step 0 + style chains + cache)

**Files:**
- Create: `shared/styles.ts` (`STYLES = {women: [...], men: [...]}` and `STYLE_UNION` (11 labels) copied from `bench/graph/g_params.json`; a vitest asserts they equal the JSON).
- Modify: `worker/lib/rerank.ts` (export `decide(env, body, signal)` = the existing `ask()` request/response code generalised to one `choice` question (shape as VERIFIED in G8), returning `{ probs, cost }`; export `pickStyles(env, base, colour, ctx, labels, signal)` = step 0 on `https://api.openai.com/v1/responses` with `env.OPENAI_API_KEY` server-side and `env.BRAIN_MODEL` (the voice brain's model), same body and schema as `jev.style_body`; one attempt each, no retry (Open question 21); both throw a typed error carrying the upstream status and a short reason on non-2xx, timeout or a malformed answer; `photo()` reads the Jev JPEG of the requested colour from R2 (`env.IMAGES.get("jev/g-<code>-<slug>.jpg")`, the colour's image key with `jev/` and `.jpg`) instead of the static `/products/jev/` path; `rerank()` keeps its behaviour and tests), `worker/db/outfit.ts` (new `suggestOutfitGraph(env, id, colour, ctx, styles?)`: base colour = the existing `color` param (repo spelling, Open question 24; unknown → the existing `{ invalid: [...] }` 400), default the first colour; read the `graph_pool` row or run BM25 + `vec` cosine for explicit requests (same rules as `candidates.py`); each candidate's colour by the same `pick_colour` rule over `color_pairs` + `color_sales` (round 2: per chain, with the core); styles = the 3 given ones (voice; exactly 3 distinct labels of `STYLES[base.gender]`, else `{ invalidStyles: [...] }` → 400 like the colour check; no step-0 top-up) or `pickStyles` (UI tap); round 1 = 3 `decide` calls in `Promise.all`; the duplicate rule; round 2 `Promise.all`; reasons as `assemble.py`; cache in `outfit_cache` by the same `context_key` (base, colour, context, given styles or null, `JEV_IMAGES`, `g_params.version`), so a tap's step 0 is cached with its outfits; any Jev or step-0 failure → `{ failed: "JEV_FAILED" | "STYLE_FAILED" }`, logged (`console.warn` with the code, upstream status and ms; never the key or headers), nothing cached, no fallback outfits), `worker/routes/catalog.ts` (`/products/:id/outfit` params: `color` (kept), `season`, `occasion` (free word ≤ 40 chars), `request` (≤ 80 chars), `request_role`, `keywords` (comma list ≤ 12), `max_total`, `styles` (comma list of exactly 3 distinct labels of `STYLE_UNION`; another count or a label not in the base gender's list → 400 `{path: ["styles"], message: "exactly 3 of ..."}`); `{ failed }` → 502 `{ error: "JEV_FAILED" | "STYLE_FAILED", details: "<upstream status + short reason, no key text>" }` (repo `ApiError` style); `page`/`algo`/`outer` removed), `shared/contracts.ts` (`Outfit.combos.max(3)`, combo-level `reason` and `style` (label), top-level `styles` and `color`; `page`/`more` dropped), `worker/env.ts` + `wrangler.jsonc` (`OUTFIT_ALGO` removed; `JEV_IMAGES` = the frozen `jev.images`, "1" or "0"), `worker/test/outfit.test.ts`, `worker/test/rerank.test.ts`.
- Golden check: `bench/graph/golden.py` writes 50 (base, context) cases (25 with given styles, 25 with a mock step 0; a second base colour in 10 of them; 10 with a round 2 where the core colour changes a candidate colour) with mock answers; a vitest feeds the same answers to the TS code and asserts identical outfits, item colours included.

**Checks:** vitest (mocked `fetch` for Jev and OpenAI: success, duplicate rule, Jev timeout / non-2xx / malformed answer → 502 `JEV_FAILED`, step-0 failure or a duplicate style in its answer → 502 `STYLE_FAILED` (each: no outfits in the body, nothing cached, a log line without key text), cache hit = 0 calls, given styles = no step-0 call, a second colour → its JPEG and a different cache key, candidate colours = lift pick or most-sold fallback, 2 or 4 styles and an invalid style → 400, validation errors 400), `shared/styles.ts` equals `g_params.json`, golden 50/50, `tsc -b`; owner live smoke with both keys in `.dev.vars`: 5 requests cold and cached, with and without `styles` (target < 5 s cold, < 0.1 s cached; measured, not a gate).

**Bạn kiểm tra:** gọi `/api/products/<id>/outfit` khi chạy `npm run dev` (có cả 2 key trong `.dev.vars`): trả 3 bộ, mỗi bộ có tên style; thêm `?styles=Smart casual,Office,Minimal` thì không gọi bước 0, chỉ 2 style thì lỗi 400; đổi `color` sang màu khác thì ảnh món gốc gửi cho Jev đúng màu đó; lần gọi thứ hai nhanh (cache); tạm xóa `OPENROUTER_API_KEY` trong `.dev.vars` thì nhận lỗi 502 `JEV_FAILED`, không có bộ đồ thay thế.

### Task G17: 3-outfit grid UI (Opus implementer)

**Files:**
- Modify: `src/shop/views/Outfit.tsx` (grid of 3 combos: 1 column mobile, 3 columns desktop; combo number, total, reason chip = the style label or "Matching set"), `src/shop/stage/store.ts` + `src/shop/stage/actions.ts` (no outfit paging; `combo` index 1..3; an error state for 502 `JEV_FAILED` / `STYLE_FAILED`: a short English message and a Retry button, no outfits), `src/lib/api.ts` (`getOutfit` new params incl. `styles`; sends the colour currently selected on the product page as `color`), `src/i18n/en.ts` (outfit keys), related tests (`src/shop/views/*.test.tsx`, `src/shop/stage/stage.test.ts`).
- Loads `ui-ux-pro-max` and `frontend-design` skills and follows `docs/design-system.md`.

**Checks:** vitest (incl. the error state and the selected colour sent), `tsc -b`, screenshot at 375 px and 1280 px in the browser pane (also of the error state).

**Bạn kiểm tra:** mở một sản phẩm → "Phối đồ": thấy 3 bộ cùng lúc, mỗi bộ có nhãn style, không có nút trang; chọn màu khác trước khi mở thì món gốc đúng màu đó; khi lỗi thấy thông báo và nút thử lại; trên điện thoại cuộn dọc dễ xem.

### Task G18: English only: i18n, search, voice prompts/tools

**Files:**
- Modify: `src/i18n/index.ts` (single `en` dictionary, `Lang = "en"`), delete `src/i18n/vi.ts` and `src/i18n/LangToggle.tsx` (+ its usages), `src/i18n/i18n.test.tsx`; `shared/contracts.ts` (`lang` accepted but only `en`, default `en`); `worker/db/catalog.ts` + `shared/search.ts` (English search text; no Vietnamese category names); `src/voice/prompt.ts` (English only; reads all 3 outfits with their style labels; passes `season`, `occasion`, `request`, `request_role`, `keywords` (brain expands, e.g. winter → padded, wool, knit, coat, lined, puffer) and `styles`: always exactly 3 labels from the base gender's list in rank order (its best 3; the customer's named style first, "something sporty" → "Sporty"); `color` = the base colour on screen (the open item's shown colour) or the one the customer named; when the tool reports a failure, say the outfit could not be put together right now and offer to try again, never invent outfits); `src/voice/tools/data.ts` (`suggest_outfit` schema: new params incl. `styles: z.array(z.enum(STYLE_UNION)).length(3)`, required, from `shared/styles.ts` (**VERIFY** the realtime tool schema accepts `minItems`/`maxItems`; if not, three required enum params `style1`-`style3`, Open question 22), description lists the women's and men's labels; `color` kept; no `page`; a 400 on `styles` becomes a ToolError naming the valid labels; a 502 becomes a ToolError "I couldn't put outfits together just now."; `say()` English only), `src/voice/language.ts` (+ test) removed or reduced to English; `bench/search/cases.json` translated to English for the re-run.
- USD everywhere: `shared/rules.ts` (`SHIPPING_FEE = 499`, `FREE_SHIPPING_THRESHOLD = 5000`, `formatVnd` → `formatUsd(cents)` = `$12.99`; callers `src/design/components/Price.tsx`, `ProductCard.tsx`, `commerce.test.tsx`, `src/shop/layout/BagSheet.tsx`, `TopBar.tsx`, `src/shop/views/Checkout.tsx`, `Lookup.tsx`, `Outfit.tsx`, `Success.tsx`, `src/voice/tools/data.ts`), `shared/contracts.ts` (comments: US cents), `src/i18n/en.ts` (`sg.deliveryHint`: "Free from $50"), voice: prompt and tool schemas take money in US dollars as said ("under fifty dollars" → 50) and convert to cents at the tool boundary (`Math.round(x * 100)`); `free_ship_gap` and `say()` read dollars. Grep check: no `VND`, `₫` or `formatVnd` left in `src/`, `shared/`, `worker/`.

**Checks:** vitest, `tsc -b`, `node bench/voice/size.mjs` (prompt + tools chars ≤ the 26,000 budget, with the `styles` enum), `bench/search/run.py` English re-run (P@3 vs the 2026-12-02 baseline, both reported), owner live voice smoke: "show me an outfit with this", "I need a winter coat with it", "something sporty with this" (tool log shows 3 `styles` starting with "Sporty", no step-0 call), "an outfit with the blue one" (tool log shows `color` blue); a vitest of the tool with a mocked 502 → the failure ToolError.

**Bạn kiểm tra:** gọi thử bằng giọng nói tiếng Anh: trợ lý đọc cả 3 bộ kèm tên style; nói "something sporty" thì bộ đầu là "Sporty"; đang xem màu xanh thì món gốc trong bộ đồ là màu xanh; giao diện không còn tiếng Việt.

### Task G19: End-to-end checks + metrics

**Files:**
- Modify: `docs/cv-metrics.md`, `docs/interview-notes.md` (graph pipeline summary in English), and, only with the owner's OK, delete superseded code (`worker/db/outfit_v2_params.ts`, v1/v2 paths in `worker/db/outfit.ts`, `seed/cobuy.json`, `seed/outfit_v2.json`).

**Checks:** full `npx vitest run`, `npx tsc -b`, local seed from scratch, 20 random bases through the UI (3 outfits with style labels, images load), outfit latency cold/cached, Jev cost per request, voice bench subset on the owner's machine.

**Bạn kiểm tra:** chạy lại toàn bộ test; xem bảng số liệu cuối trong `docs/cv-metrics.md`; quyết định xóa code cũ hay giữ.

**P5 gate:** Opus whole-branch review; controller stops for the owner.

---

## Open questions (each with the recommended default the plan uses)

Resolved by D5-D9 and removed: the old "no layer needed" question (now an option of the `choice` call, D6), the contrast question (contrast picks dropped, D6) and "Jev photos" (JPEG copies + pilot comparison, D7). Their numbers now hold new questions.

1. **Holdout size.** **Decided (owner, 2026-12-06): 80 bases** (strata women 20/17/12/12, men 8/6/5). Reason (measured on `.cache/reco/judge_h1`): per-base SD of wearability A1 0.380 / v3 0.516, of defect incidence 0.207 / 0.298; simulated P(defect CI upper ≤ 33.9% | true 24%) = 0.91 at 48 bases (A1 spread) / ~0.63 (v3 spread, normal approx) vs 0.99 / ~0.84 at 80. Wearability half-width at 80: ~±0.08 (A1 spread) / ~±0.11 (v3 spread), estimate. 1 request of 3 outfits per base × 2 runs = 160 judge requests (~25 min) and 80 live G requests.
2. **Step-0 model id.** **Decided (owner, 2026-12-06):** step 0 uses the voice brain's current model, `BRAIN_MODEL` in `wrangler.jsonc` (today `gpt-6-luna`): the Worker reads `env.BRAIN_MODEL`, the Python reference reads the same value with `candidates.brain_model()` (one regex over `wrangler.jsonc`); `g_params.json` has no model of its own; the G12 freeze records the value.
3. **Structured output + image input on that model.** Default: Responses API, `text.format` strict `json_schema` with three enum fields (`first`, `second`, `third`; avoids relying on `minItems`), base photo as an `input_image` data URL, `reasoning.effort` low; VERIFIED in G8. If the model refuses images: step 0 runs text-only and the report says so.
4. **Outer bases.** The brief only spells out top/bottom → outer. Default: core slot = tops (+ dresses for women), then a required bottom (no "no layer needed" option) when the core is a top, no second round for a dress core. Dress bases: one round over outers + "no layer needed".
5. **Does season/occasion context count as an "explicit request"?** Default yes when it brings keywords (they become BM25 queries for every slot and distance only ranks); budget alone does not. Graph neighbours are kept under an explicit request only if they match the BM25 hits.
6. **Judge rubric frame.** "Same rubric", but `INSTR_COMBO` says "Vietnamese customers, warm climate" and "names in Vietnamese and English". Default: exactly two frozen sentence edits (Northern-European seasons; English names + H&M colour names), and the item line uses H&M fields only.
7. **How A1 runs on the new catalog.** Moot (owner, 2026-12-06): A1 is no longer run (G11 removed).
8. **Image size/format for R2.** Default 480 px wide WebP q78, ≤ 3 colours per product (~15k files, roughly 350-450 MB, estimate), flat keys `g-<code>-<slug>.webp` served by the existing `/api/images/:key`. **Decided (owner, 2026-12-06):** a Jev JPEG for every colour (same set as the WebPs, ~15k files; 480 px wide, q80; roughly 500-800 MB, estimate) under `jev/g-<code>-<slug>.jpg`, because the base photo must be the colour the shopper selected. Local R2 filled by `bench/graph/r2_local.mjs`; remote upload by the owner.
9. **Vietnamese catalog and i18n code.** Default: P5 deletes `src/i18n/vi.ts`, `LangToggle`, Vietnamese voice strings and the 300-product seed content from the active path (they stay in git history); `seed/catalog.json` + `seed/content/` are removed in G19 only with the owner's OK. **Decided:** USD only (integer cents), see Global constraints.
10. **One `.cmd` for both keys.** **Decided (owner, 2026-12-06):** `run_jev.cmd` reads `OPENROUTER_API_KEY` and `OPENAI_API_KEY` and refuses to start if either is missing (one double-click per run). No separate `run_styles.cmd`.
11. **Context set for the judge.** Default: primary measurement with no context (like the A1 holdout); context handling is checked only in the pilot (10 context requests per mode, by eye + numbers), not judged.
12. **"Frequent" defect for enrichment.** Default ≥ 10 per 100 outfits in the G arm (pre-registered in G12).
13. **Thresholds p10/p25.** **Decided (controller, P2 phase review 2026-12-06): G7 uses the out-of-sample `test_p10`/`test_p25` (0.331/0.445)**; the in-sample values (0.484/0.567) drop 45.5% of held-out positives. Original default: percentiles of cosine over all network edges in the final (all-data) embedding, the space used online; the time-split values are reported beside them.
14. **Ledger.** Default: a new ledger `.superpowers/sdd/2026-12-06-graph-reco/progress.md`, not the voice-shop one.
15. **Styles from the voice brain.** **Decided (owner, 2026-12-06):** the brain always sends exactly 3 labels (its best 3, the customer's named style first); the tool schema requires exactly 3 enum values (not nullable); fewer, more, duplicate or wrong-gender labels → 400 naming the valid labels; no step-0 top-up on the voice path.
16. **"No layer needed": phrasing and repeats.** Default: option id `none`, text = the outfit without the extra piece + `" | worn as is: no layer needed"` (dress base: `" | worn alone: no layer needed"`). It may be picked by several chains (their cores differ), except on a dress base, where two `none` picks would be the same outfit, so it counts as an item there.
17. **`choice` limits.** A call has 20 options (+ `none` = 21) and, in photo mode, up to 22 images (base, core, 20 options). Default: one `choice` question per call as above. G8 VERIFIES the option and image limits on the docs; if either is lower, stop and ask (fallback idea: 10 + 10 options in two parallel questions, the winners compared in the same round's probabilities).
18. **Jev or step-0 failure.** **Decided (owner, 2026-12-06):** no fallback outfits. The Worker returns 502 `{"error": "JEV_FAILED" | "STYLE_FAILED"}` with a message without key text, logs it, caches nothing; the UI shows an error state with Retry; the voice tells the customer it failed. The Python reference reports the request as failed.
19. **Step-0 cost in USD.** **Decided (owner, 2026-12-06):** report step-0 tokens per request beside the Jev USD (the Responses API returns tokens, not USD).
20. **Candidate colour.** **Decided (owner, 2026-12-06):** learned colour pairing from purchase data: G1 keeps the article (colour) per basket row, G2 counts same-basket colour pairs per gender and role pair (lift, floor n_ab ≥ 20) and each product's sales per colour; online, a candidate takes its catalog colour with the highest lift against the base colour (lift ≥ 1), else its most-sold catalog colour; text, Jev photo and outfit card use that colour.
21. **Retries.** **Decided (owner, 2026-12-06):** no retries anywhere. Python `call` / `pick_styles` make one attempt and raise with the HTTP status and a short body excerpt (no key, no headers); `g_run.py` stops the pilot/holdout run at the first failure (the owner wants the cause; finished requests stay cached). The Worker makes one attempt and returns 502 `JEV_FAILED` / `STYLE_FAILED` with the status and a short reason in `details`, logged.
22. **Exactly 3 styles in the realtime tool schema.** **Decided (owner, 2026-12-06):** keep `z.array(...).length(3)` with the VERIFY note in G18; if strict mode rejects `minItems`/`maxItems`, use three required enum params `style1`, `style2`, `style3` (rank order).
23. **Base colour of the A1 arm in P4.** Moot (owner, 2026-12-06): no A1 arm.
24. **Names: `color` and error codes.** **Decided (controller for the owner, 2026-12-06):** keep the existing `color` param (route, voice tool, contracts) and upper-case codes `JEV_FAILED` / `STYLE_FAILED`, as the repo's `ApiError` codes.
25. **Go rule for P5.** **Decided (owner, 2026-12-06):** gated: the pre-registered floors (wearability mean CI lower ≥ 3.70 **and** defect incidence CI upper ≤ 33.9%, primary and page-fill view) must hold, then the owner says go after reading the report. 3.70 = v3 on the A1 holdout, a "no worse than old production" floor, not calibrated (those packets mixed v3 and A1 outfits); 33.9% = A1's 23.9% + 10 pp.
26. **Colours per product and the colour-pair floor.** **Decided (owner, 2026-12-06):** G3 no longer uses `pick_colors`: catalog colours = the eligible colours sorted by basket sales, top 3 with a good photo; the first colour is the best seller and the default everywhere. Pairs are kept from n_ab ≥ 20 and used when lift ≥ 1.0.
27. **Round-2 candidate colour.** **Decided (owner, 2026-12-06):** argmax over the candidate's catalog colours of the mean of the lift against the base colour (base-role pair) and the lift against the chosen core's colour (core-role pair); only one pair present → that one; none → most-sold colour. The round-2 candidate list stays shared; colours are set per chain. Watch `flat_monotone` in the judge report (lift favours same-colour pairs).
