# Recommendation evaluation harness (bench/reco)

Offline test set and baselines for the outfit recommender. Spec (binding): `docs/superpowers/specs/2026-12-04-reco-eval-design.md`.
H&M data is untrusted: only DuckDB reads parquet, Python runs with `-I`, generated files live in the gitignored `.cache/reco/`.

| File | Role |
|---|---|
| `config.json` | Frozen settings: fold dates, `pool_weeks`, caps, seeds, bootstrap, K list, partner roles. Committed. |
| `role_map.json` | DRAFT `product_type_name` -> role and `index_group_name` -> gender. **Owner reviews** (`"review": true` marks my doubts). |
| `probe.py` | Read-only look at the data (already existed). |
| `build_eval.py` | DuckDB. Builds queries, positives, candidate pools, lift tables, `manifest.json` (needs duckdb + numpy). |
| `common.py`, `metrics.py`, `baselines.py`, `shop.py` | Pure numpy: loader, ranking engine, metrics, baselines, shop data and the production scorer port. |
| `run_baselines.py`, `report.py` | Run the baselines / print the markdown tables. |
| `selftest.py` | Synthetic-data checks (no duckdb, no H&M data). |
| `embeddings.py` | DuckDB + gensim + scipy. Train-period item2vec and PPMI-SVD embeddings (+ cold-start back-off), attribute priors, mean prices, per fold and per split cutoff. |
| `features.py`, `candidates.py` | Pure numpy. Pair features; stage-1 candidate generation (union of top-N sources) and its recall report. |
| `models.py`, `train_ranker.py`, `run_models.py` | Scorers (embedding / prior only, two-stage), numpy logistic ranker, LightGBM LambdaRank trainer, test-set scoring in the baseline result format, `--human` aesthetic check. |
| `selftest_ranker.py` | Synthetic checks of all of the above (numpy only; LightGBM / gensim / scipy parts are stubbed or skipped when missing). |

## Commands (Windows PowerShell, repo root)

```powershell
$env:PYTHONIOENCODING = "utf-8"

# 0. selftest (seconds; needs only numpy)
uv run --no-project --with numpy python -B -I bench/reco/selftest.py

# 1. probe (optional, once; ~1-3 min). Prints schema, product types, baskets per quarter -> .cache/reco/probe.txt
uv run --no-project --with duckdb python -B -I bench/reco/probe.py .cache/articles.parquet (Get-ChildItem .cache/hm/*.parquet | % FullName)

# 2. REVIEW bench/reco/role_map.json first (it is read by step 3). build_eval prints product types that are missing from it.

# 3. build the frozen test set -> .cache/reco/{S,W}/ + manifests (heavy: ~10-30 min, a few GB RAM; pass --memory-limit 12GB if RAM is tight)
uv run --no-project --with duckdb --with numpy python -B -I bench/reco/build_eval.py .cache/articles.parquet (Get-ChildItem .cache/hm/*.parquet | % FullName) --memory-limit 12GB

# 4. baselines on the test split (random, popularity, lift, production on L2) -> .cache/reco/results/<model>_<fold>_<level>.json (~1-5 min)
uv run --no-project --with numpy python -B -I bench/reco/run_baselines.py

# 5. comparison tables for docs/cv-metrics.md
uv run --no-project --with numpy python -B -I bench/reco/report.py --subsets --health
```
### Learned models (after steps 3 and 4; design in the spec, section "Models")
```powershell
$env:PYTHONIOENCODING = "utf-8"

# 6. selftest of the learned-model code (seconds, numpy only)
uv run --no-project --with numpy python -B -I bench/reco/selftest_ranker.py

# 7. embeddings + attribute priors, per fold and per split cutoff (valid = baskets before the valid start, test = before the test start)
#    reads the parquet files via DuckDB again (like build_eval.py); item2vec on 1 thread (deterministic) + SVD.  ESTIMATE: ~20-60 min per fold, 4-8 GB RAM, +2 GB with --memory-limit 12GB
uv run --no-project --with duckdb --with numpy --with gensim --with scipy python -B -I bench/reco/embeddings.py .cache/articles.parquet (Get-ChildItem .cache/hm/*.parquet | % FullName) --memory-limit 12GB
#    smoke test: add  --folds S --splits valid --skip-item2vec   (SVD only, a few minutes)

# 8. stage-1 recall: how many positives survive candidate generation (bounds the ranker).  ESTIMATE: ~2-6 min per fold/level/split, < 2 GB
uv run --no-project --with numpy python -B -I bench/reco/candidates.py

# 9. train the rankers on the VALID queries (LightGBM LambdaRank + numpy logistic regression).  ESTIMATE: features ~5 min, LightGBM ~2-10 min per fold/level, 2-4 GB
uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/train_ranker.py

# 10. score the TEST queries -> .cache/reco/results/<model>_<fold>_<level>.json (same format as the baselines).  ESTIMATE: ~3-8 min per fold/level
uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/run_models.py

# 11. one table for everything (adds the stage-1 recall table)
uv run --no-project --with numpy python -B -I bench/reco/report.py --subsets --health

# 12. (optional) small-sample aesthetic check on the owner's graded pairs; fold S, L2, test-cutoff features
uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/run_models.py --human
```
### v2 blend (ranker + production rule score - popularity penalty), after step 10
```powershell
# 13. selftest of blend / export / SQL generator (synthetic world on the real shop; numpy + node)
uv run --no-project --with numpy python -B -I bench/reco/selftest_v2.py

# 14. grid alpha x lambda, selection by leave-one-base-out on the human labels (constraint: valid HitRate@3 >= popularity), TEST metrics of the chosen config
#     -> .cache/reco/{v2_blend.md, v2_blend_grid.json, v2_blend_choice.json}, results/v2_blend_<fold>_L2.json (report.py shows a v2_blend row). Add --ranker lgbm to blend with LightGBM.
uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/blend.py

# 15. export the runtime data (ranker per shop pair + log-popularity + alpha/lambda) -> seed/outfit_v2.json, then the migration + worker/db/outfit_v2_params.ts
uv run --no-project --with numpy --with lightgbm python -B -I bench/reco/export_v2.py
node seed/outfit_v2_sql.mjs
```
Runtime switch: `OUTFIT_ALGO` in wrangler.jsonc vars ("v1" default, "v2"), per request `?algo=v1|v2`. The exported features lag the data by the last 13 weeks (fold-S test cutoff).

Notes. Step 7 is the only new step that touches the H&M files. All sizes and runtimes above are ESTIMATES (nothing here was run on real data); record the measured values in `docs/cv-metrics.md`.
`embeddings.py --workers 8` makes item2vec faster but not bit-reproducible (the default `workers=1` is). Models are trained and evaluated per (fold, level): the L2 ranker sees only the shop's 300 products (small n, wide CIs).
Smoke tests: `candidates.py`, `train_ranker.py`, `run_models.py` accept `--max-queries 500` (the result files say so). Test results are never produced for `--split valid`; the rankers are trained on valid, so valid numbers would be in-sample.

(`-B` stops Python writing `__pycache__` next to the scripts. In Git Bash you can pass `.cache/hm/*.parquet` directly; the scripts also expand `*` themselves.)
Runtimes are estimates, not measured: I could not run DuckDB where I wrote the code. Record the real numbers in `docs/cv-metrics.md`.
Quick smoke test on one shard: pass only `.cache/hm/train-00000-of-00007.parquet` (fold S then uses that shard's last date). `run_baselines.py --max-queries 500` subsamples; the result file says so.
Options: `run_baselines.py --folds S --levels L2 --models lift,production --split valid` (valid-split results get a `_valid` suffix; use it for tuning later models, never the test split).

## What is built (per fold, level L1 = H&M-wide, L2 = the 300 shop products)
* Basket = (customer, day); item = `article_id // 1000`. Query = (customer, day, base product) whose basket holds at least one product of a complementary role (config `partner_roles`, same table as the shop) **and the same gender**. Positives = all such products. At most 3 queries per customer and per split (seeded `md5` order), then at most 20,000 queries per split (seeded). Counts before/after each cap are in the manifest.
* Fold S: test = last 13 weeks ending at `max(t_dat)`, valid = the 13 weeks before (dates written to the manifests). Fold W: fixed dates from `config.json`.
* Every feature uses data strictly before the split start: lift (all baskets before the cutoff), popularity (the 4 weeks before the cutoff), `base_train_n`, `base_cobuy_n`. So test features include the valid period; valid features stop at the valid start.
* L1 candidates: complementary-role, same-gender products sold at least once in the 4 weeks before the split start; full ranking, no sampling. Positives outside the pool stay in the denominator of Recall/NDCG (cannot be hit); `positives_in_pool_share` in the manifest is the ceiling.
* L2 candidates: all shop products with a complementary role and the same gender (stock ignored).
* Lift: `n_ab * N / (n_a * n_b)` over baskets before the cutoff, N = all baskets, support >= `lift_min_support` (3), rounded to 4 decimals as in `seed/cobuy.py`. L2 uses cobuy.py exactly, including the Nov-Feb rule for winter products; L1 has no winter rule (H&M-wide products have no season label).

## Files in `.cache/reco/<fold>/`
`L{1,2}_{valid,test}_queries.csv` (qid, customer_id, d, base, brole, bgender, n_pos, base_train_n, base_cobuy_n), `..._positives.csv` (qid, pc), `..._items.csv` (pool: pc, role, gender, pop, colour), `..._lift.csv` (directed: x=base, y=candidate, n, lift), and `manifest.json` (dates, counts, positives/candidates per query, cold-start share, SHA-256 of every file). `run_baselines.py` re-hashes the files and refuses to run if they changed. `.cache/reco/manifest.json` has the config hash, role_map hash, DuckDB version, data summary and unmapped types.

## Metrics
HitRate@3/@10, NDCG@3/@10, MRR (full ranking), Recall@3/@10 with multiple positives; 95% percentile bootstrap over queries (1,000 resamples, seeded). Subsets: cold start (base with no train sale / no train co-purchase), base role, gender. Health: coverage@10 (distinct recommended items / items that are candidates of some query), mean popularity percentile of the top-10 (mid-rank within the query's candidates), mean distinct colour families in the top-10 (L1: H&M `perceived_colour_master_name`; L2: the shop's `colorFamily` of the first colour), scoring latency per query.

## Known simplifications (also in `shop.py`)
* Production scorer (L2): single-item partner ranking by `blend(rule, colour harmony, lift)` 0.4/0.3/0.3 with the NULL re-spread; base colour = first catalogue colour, candidate colour = best harmony, stock ignored; lift from the fold's TRAIN period (not `seed/cobuy.json`, which has seen the test weeks); pattern-clash pairs (dropped by `pairRule`) are ranked last; no combo builder / outer slot / 6-per-slot cut; ties by product code. The port was checked against the TypeScript (`pairRule`, `colorHarmony`, `colorFamily`) on all 90,000 shop pairs: 0 mismatches.
* Ties in every ranker are broken by product code ascending (deterministic). Popularity therefore favours small codes among equals.

## v3 (round 1): Python reference + blind LLM judge
Design (binding): `.superpowers/sdd/2026-11-26-voice-fashion-shop/reco-v3-design.md`. Round 1 adds NO runtime TypeScript; round 2 ports `shop.py`'s v3 functions to `shared/outfit.ts` / `worker/db/outfit_v3.ts` with `v3_params.json` as the parameter source.

| File | Role |
|---|---|
| `v3_params.json` | The frozen defaults (weights, occasion matrix, formality targets, palette table, fresh-slot rules). Not tuned on fold-S test. |
| `shop.py` (v3 section) | `occasion_compat`, `context_score`, `context_gate`, `is_palette_neutral`, `palette_score`, `v3_tables` (cf, ranker prior m, pop_pct from `seed/outfit_v2.json` + `.cache/reco/S/L2_test_items.csv`), `v3_partners`, `build_combos_v3` (+ `v3_single_ranking` for the offline harness). `load_shop` also returns `name_vi` and `price` (port of `price()` in seed/build.ts, checked on all 300 rows of `seed/seed.sql`). |
| `dump_combos.ts` | The REAL `buildCombos`/`blend`/`bestColor`/`blendV2`/`pairRule` -> v1 and v2 combos of every base -> `.cache/reco/judge/combos_v1v2.json`. |
| `v3_eval.py` | Fold-S L2 test metrics for popularity / lift / v1 / v2 / v3 (+ novelty, combo metrics, descriptive wHabit rows, human check) -> `.cache/reco/v3_eval.md`, `results/v3_S_L2.json`. |
| `judge_export.py` | Blind packets (30 stratified bases x v1/v2/v3 page-1 combos, deduplicated and shuffled; pair mode for the owner's judged bases) -> `.cache/reco/judge/{combo,combo_r2,pair,pair_r2}.jsonl`, `packet.md`, `key.json`. |
| `judge_gpt.mjs` | Runs the packets through the ChatGPT Codex backend (Codex login, no API key). Resumable. |
| `judge_score.py` | Aggregates the judge's answers -> `.cache/reco/judge/report.md`. |
| `selftest_v3.py` | Synthetic checks of all of the above (no data files needed). |

```powershell
$env:PYTHONIOENCODING = "utf-8"

# 1. selftest (about 10 s)
uv run --no-project --with numpy python -B -I bench/reco/selftest_v3.py

# 2. v1 / v2 combos from the real TypeScript (< 1 s). Node >= 22.6 runs the .ts directly; the repo's resolve hook adds the missing .ts suffixes.
node --import ./bench/voice/ts-register.mjs bench/reco/dump_combos.ts
#    alternative with esbuild (as in the design brief):
#    npx esbuild bench/reco/dump_combos.ts --bundle --platform=node --format=esm --outfile=.cache/reco/judge/dump.mjs ; node .cache/reco/judge/dump.mjs

# 3. offline metrics (about 5 s) -> .cache/reco/v3_eval.md, .cache/reco/results/v3_S_L2.json
uv run --no-project --with numpy python -B -I bench/reco/v3_eval.py

# 4. judge packets (about 2 s; deterministic for --seed 20261208). Runs the no-leak check.
uv run --no-project --with numpy python -B -I bench/reco/judge_export.py

# 5. the judge. Needs the Codex login (~/.codex/auth.json, open Codex first; on a 401 open Codex again and re-run, finished bases are kept).
node bench/reco/judge_gpt.mjs --mode pair --dry-run          # prints the request body, sends nothing
node bench/reco/judge_gpt.mjs --mode combo --dry-run
node bench/reco/judge_gpt.mjs --mode pair                    # 18 requests: judge validity vs your labels. Read this result BEFORE trusting any combo number.
node bench/reco/judge_gpt.mjs --mode combo --run 1           # 30 requests
node bench/reco/judge_gpt.mjs --mode combo --run 2           # same combos, different letters
#    flags: --limit N (try 2 first), --concurrency N (default 2), --model (default gpt-6.2-sol), --effort (default medium)
#    If the server answers 400 the first 300 characters of its error are printed: report them (text.format / reasoning may be unsupported on this route).

# 6. score -> .cache/reco/judge/report.md
uv run --no-project --with numpy python -B -I bench/reco/judge_score.py
```
Assumptions, the same for every algo in the comparison: stock ignored, base colour = the first catalogue colour, no budget, no request occasion. The v3 numbers are EXPLORATORY: `seed/outfit_v2.json` has test-cutoff features and the design chose the fresh-slot variant after seeing fold-S test; judge-serendipity (pre-registered primary: v3 beats v2 with wearability non-inferior) is the confirmation.
`v3_eval.py` metric definitions: prim(b) = popularity top-5 union lift top-3 of the base's whole candidate list (fold-train lift); unexpected@3 = share of top-3 items outside prim(b); serendipitous HR@3 = a positive in the top-3 that is outside prim(b). The v3 single-partner list applies the context gate (a gated positive is a miss) and the fresh rule at ranks 3/6/9. Combo selection follows production's outer rule (an outer repeats only when no unused outer fits); a fresh combo may not duplicate a page-mate (same colour family AND same H&M product type on every matching core role).

## A1 (warmth-aware): v3 + warmth gates + formality gap-0-first (round 4)
Spec (binding): `.superpowers/sdd/2026-11-26-voice-fashion-shop/reco-loop/proposal_r4.md`; frozen controller / implementer decisions: `reco-loop/a1_decisions.md`. Python reference only, no runtime TypeScript. v3 stays the default unless A1 passes the blind holdout.

| File | Role |
|---|---|
| `a1_params.json` | v3 parameters + `climate: "warm"`, `warmthGate`, `comboFormalityFirst: 0`, `formalityFallbackPenalty: 0.15`, `warmthOverrides: {}`. |
| `shop.py` | `warmth()` (field `warmth` 0..3 on every product), `warmth_defects` / `context_defects(..., base)` (gate G3 b-d), `climate_candidates` (G2), `a1_params()`; `build_combos_v3` = `_combo_candidates` + `_select_combos` (with v3 parameters bit-identical to round 1; with A1 the C0 / C1 gap-0-first pool). |
| `a1_eval.py` | Offline guard (single-partner HR@3 >= 0.455 with the A1 gates) and combo metrics v3 vs A1 over all 269 bases -> `.cache/reco/a1_eval.md`. |
| `selftest_a1.py` | Gates, gap-0-first fill, dress two-outer key, short / empty pages, bare-core fallback, winter-request G2 off, v3 reproduction, holdout export, A1 verdict. |
| `judge_export.py --arms v3,A1` | Holdout packets (30 bases, seed 20261206, round-1 + owner-judged bases excluded) + the freeze file. |
| `judge_score.py` | Generalised: arms from `key.json`; for v3 + A1 it prints the release criteria and `VERDICT: PASS/FAIL`. |

Release rule (wearability upgrade): PASS = wearability CI lower > 0 AND defect incidence CI upper < +5 pts (a tolerance) AND novelty CI lower > -0.25 AND serendipity CI lower > -10 pts AND colour CI lower > -0.25 AND the short-page veto (missing slots imputed W 1 + defect, novelty / colour 1, serendipity 0, both arms). Paired bootstrap over bases (2,000 resamples, seed 7, mean of the 2 runs). Defect reduction is a secondary.

```powershell
$env:PYTHONIOENCODING = "utf-8"
uv run --no-project --with numpy python -B -I bench/reco/selftest_a1.py                       # about 15 s
uv run --no-project --with numpy python -B -I bench/reco/a1_eval.py                           # about 10 s -> .cache/reco/a1_eval.md
# freeze BEFORE the packets (sha256 of shop.py, params, scripts, rubric, holdout ids, decisions) -> .cache/reco/a1/r4_freeze.json
uv run --no-project --with numpy python -B -I bench/reco/judge_export.py --arms v3,A1 --seed 20261206 --exclude round1,judged --out .cache/reco/judge_h1 --freeze
uv run --no-project --with numpy python -B -I bench/reco/judge_export.py --arms v3,A1 --seed 20261206 --exclude round1,judged --out .cache/reco/judge_h1   # verifies the freeze, writes combo.jsonl, combo_r2.jsonl, key.json, packet.md
# the judge (double-click .cache\reco\judge_h1\run_h1.cmd, or by hand)
node bench/reco/judge_gpt.mjs --mode combo --run 1 --dir .cache/reco/judge_h1
node bench/reco/judge_gpt.mjs --mode combo --run 2 --dir .cache/reco/judge_h1
uv run --no-project --with numpy python -B -I bench/reco/judge_score.py --dir .cache/reco/judge_h1   # -> report.md with the VERDICT line
```
`--exclude` takes `round1` (the 30 bases of `.cache/reco/judge/key.json`), `judged` (the owner's 18) and / or product ids. Do not edit `shop.py`, the params, `judge_export.py`, `judge_score.py` or `selftest_a1.py` after the freeze: the export refuses to run on a hash mismatch.
