# P4 pre-registration: blind GPT-judge measurement of the graph recommender G

Written 2026-12-06, before any holdout run. The owner approves this text, then `judge_export_g.py --freeze` hashes it together with the code and data it names (item 11). Nothing below changes after the freeze.

1. **Question.** How wearable, defect-free, colour-harmonious, context-fitting and serendipitous are G's 3 outfits per base on the judge's absolute scales, and does G clear the go floors (item 7)?

2. **Arm.** `G` only: `assemble.recommend` with the frozen `bench/graph/g_params.json`, live step 0 and live Jev, **no context**, base in its first colour (its best seller), candidates in their `pick_colour` colour. No A1 arm. `jev.images` is `false` (text-only Jev): after a blind judge on the pilot, text beat text+photo 32 of 52 times with equal wearability (4.24 vs 4.24) at one fifth of the cost (numbers in `docs/cv-metrics.md`, rows "G10 Jev pilot (live)" and "G10 mode judge"). Step 0 (style pick) runs through the owner's local Codex login (`g_run.py --codex`), model = `BRAIN_MODEL` of `wrangler.jsonc` (`C.brain_model()`, recorded in `freeze.json`); Jev is `typesafe/jev-1.14` on OpenRouter.

3. **Holdout.** 80 bases, seed `20261212`, strata women top 20 / bottom 17 / dress 12 / outer 12, men top 8 / bottom 6 / outer 5, drawn from the catalog in `md5(f"{seed}-{code}")` ascending order per stratum, excluding every base looked at during development (listed in `freeze.json` under `excluded`): the 20 pilot bases (`g_run.select_pilot`), all bases of `pilot_contexts.json` and all bases of `.cache/graph/pilot/results.jsonl`. No condition on G having outfits (missing outfits are imputed, item 6).

4. **Judge.** `bench/reco/judge_gpt.mjs`, `gpt-6.2-sol`, effort medium, the owner's Codex login, concurrency 1, 2 runs with different shuffles. Rubric = `INSTR_COMBO` of `bench/reco/judge_export.py` with exactly two frame edits (their hash is `rubric_sha256` in the freeze):
   - "(Vietnamese customers, warm climate, H&M-style garments)" becomes "(Northern-European customers and seasons, H&M garments)";
   - "Names are given in Vietnamese and English; colours as a name and a hex code." becomes "Names and descriptions are given in English; colours as H&M colour names."

   Item line: `name | product type | role | gender | colour | section | price | description (<= 200 chars)`, price as US dollars. Packets hold no reasons, style labels, scores or algorithm names; the `LEAK` regex is checked on everything except the description text.

5. **Packets.** One request per base with G's 3 outfits, shuffled with `Random(f"{seed}-{run}-{base}")`. Request id is `"<base>"`.

6. **Unit and statistics.** The unit is the base. Per-base value = mean over its shown outfits, then mean over the 2 runs. The reported value = mean over bases with a 95% percentile bootstrap CI over bases (2,000 resamples, seed 7; `judge_score.boot_diff(values, n=2000, seed=7)`, which bootstraps a mean). Missing outfits (fewer than 3): the primary view uses the mean of the shown outfits; a base with none gets the imputed values W 1, defect 1, novelty 1, colour 1, context 1, serendipity 0. Page-fill view: every missing slot of 3 is imputed the same way, then the same statistics.

7. **Go floors.** Both must hold, in the primary and in the page-fill view; then the owner decides go / no-go from the report:
   - wearability mean, CI lower bound >= 3.70, **and**
   - defect incidence (share of outfits with at least one defect), CI upper bound <= 33.9%.

   Why: the reference numbers come from another catalog, so the floors are absolute. 3.70 = v3 on the A1 holdout, a "no worse than old production" floor, not calibrated (those packets mixed v3 and A1 outfits, about 4.3 per request: 130 per run over 30 requests, `.cache/reco/judge_h1/key.json`). 33.9% = A1's defect incidence 23.9% + 10 pp. The page-fill view equals the primary view when every base has 3 outfits.

8. **Reported (mean [95% CI]).** Wearability; defect incidence and defects per 100 outfits by type; colour harmony; context fit; novelty; judge-serendipity (share of outfits with novelty >= 4 and wearability >= 4); run-to-run quadratic-weighted kappa; means and defect rate per style rank 1 / 2 / 3 (report only); `flat_monotone` defects per 100 called out (lift tends to favour same-colour pairs); G's latency per round, Jev cost (USD) and step-0 tokens, duplicate-resolution rate, share of bases with 3 distinct outfits, share of candidate colours decided by lift.

9. **Reference row (not paired, not gated).** The A1 frozen holdout of 2026-12-05 (`docs/cv-metrics.md`, `.cache/reco/judge_h1/report.md`): wearability 4.13, defect incidence 23.9%, colour 4.53, context fit 4.34, novelty 3.17, judge-serendipity 31.1% (30 bases of the old 269-product catalog, 3 outfits each), with v3 from the same holdout (3.70, 48.3%) as the old production level. Labelled "different catalog, not paired; packets mixed v3 and A1 outfits".

10. **Enrichment rule.** A defect type is "frequent" when G shows >= 10 per 100 outfits of it; then propose the cheapest fix for that type only (for example `season_mismatch` to A1's keyword warmth rule, `formality_mismatch` to one offline Jev formality pass). Nothing is added in P4 itself.

11. **Freeze.** After approval, `judge_export_g.py --freeze` writes `.cache/graph/judge_g1/freeze.json`: seed, the 80 bases with strata and the excluded list, `brain_model`, `rubric_sha256`, an item-line example, the item-9 numbers, and the sha256 of `g_params.json`, `candidates.py`, `jev.py`, `assemble.py`, `bm25.py`, `.cache/graph/emb/choice.json`, `.cache/graph/emb/vectors.json`, `.cache/graph/colour_pairs.json`, `judge_export_g.py`, `bench/reco/judge_score.py` and this file. Every later mode refuses to run when any hash or the brain model differs. No re-run on the same holdout and no parameter change after the freeze.

12. **Expected size.** 80 bases x 1 request x 2 runs = 160 judge requests; at most 240 outfits per run.
