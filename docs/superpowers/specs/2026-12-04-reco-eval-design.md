# Recommendation evaluation: the standard test set (design, 2026-12-04)

Status: owner approved the direction on 2026-12-04 ("bạn làm đi"). Supersedes the "algorithms only, no trained model" rule of spec §7.8 for **offline-trained** models: small models (item2vec / ALS embeddings, a LightGBM or logistic ranker) may be trained offline on H&M data and shipped to the Worker as score tables or weights. Runtime stays a table lookup + blend (no model server).

## Task
Complementary item recommendation (outfit completion): given a base product, rank products of a complementary role (top↔bottom, + outer; dress → outer; outer → top/bottom/dress) so that the ones customers actually bought together rank first.

## Ground truth
- Basket = one customer, one day (`customer_id`, `t_dat`); products = `article_id // 1000` (product code; colours of one product are one item).
- Query = (customer, day, base product) where the basket also holds at least one complementary-role product. Positives = those products. Same product in another colour never counts.
- At most 3 queries per customer per fold (seeded sample) so heavy buyers do not dominate.

## Time split (no leakage)
Every feature (popularity, lift, embeddings, ranker training labels) uses only data before the fold's test start.
- **Fold S (main, summer):** test = last 13 weeks of the data; validation = the 13 weeks before; train = everything earlier.
- **Fold W (winter check):** test = 2019-11-01..2020-01-31; validation = 2019-09-01..2019-10-31; train = earlier.
(Exact dates are fixed after `bench/reco/probe.py`; written into `bench/reco/config.json`.)

## Two levels
- **L1 H&M-wide:** all H&M products. Roles from `product_type_name` through a reviewed mapping (`bench/reco/role_map.json`, owner-checked). Gender from `index_group_name` (Ladieswear/Divided → women, Menswear → men; others excluded). Candidates = every complementary-role, same-gender product sold at least once in the 4 weeks before the test start (full ranking, no negative sampling: sampled metrics are biased, Krichene & Rendle 2020). Positives outside the candidate pool still count as misses.
- **L2 Shop:** the 300 catalogue products; candidates = the shop's own hard filters (role, gender, stock ignored offline). Small n: always reported with confidence intervals.

## Metrics
HitRate@3 (the screen shows 3 combos), HitRate@10, NDCG@10, MRR, Recall@10; 95% bootstrap CIs (1,000 resamples over queries, fixed seed). Subsets: cold-start bases (no train sale / no train co-purchase). Health: catalogue coverage@10, mean popularity percentile of recommendations, distinct colour families in the top 10, latency per query.

## Baselines (must be beaten on the same frozen queries)
random (valid candidates), popularity (role+gender, trailing 4 weeks), co-purchase lift (train period, same rules as `seed/cobuy.py`), and on L2 the current production scorer (rules + colour + lift).

## Frozen artefacts
`bench/reco/config.json` (dates, seeds, caps) and the builder script are committed; the generated query/candidate files live in `.cache/reco/` (gitignored, reproducible byte-for-byte from the config). Each run writes `.cache/reco/results/<model>_<fold>_<level>.json`; `bench/reco/report.py` prints the comparison table for `docs/cv-metrics.md`.

## Human labels (owner)
1. Review `role_map.json` in `bench/reco/label.html` (product types → role).
2. Blind pairwise outfit ratings (20-30 pairs) in the same page, exported as JSON, to measure agreement with a vision-LLM judge later.

## Models (offline-trained, added 2026-12-04)
Everything below is evaluated on the SAME frozen test queries and files as the baselines (`run_models.py` writes `.cache/reco/results/<model>_<fold>_<level>.json`; `report.py` prints one table). Code: `bench/reco/{embeddings,features,candidates,models,train_ranker,run_models}.py`; settings in `config.json` under `models`.

**Behaviour embeddings** (`embeddings.py`). From same-day baskets (customer, day) with at least 2 products of L1 or shop products, product-code level, strictly before the cutoff of the split (valid: before the valid start; test: before the test start). Baskets longer than 30 items keep a seeded random subset of 30.
- *item2vec*: gensim skip-gram, 64 dimensions, window 30 (= the whole basket), 5 negatives, 10 epochs, no subsampling, items shuffled within the basket on every pass, seeded, 1 worker (deterministic).
- *SVD*: truncated SVD (dimension 64, seeded start vector) of the PPMI item-item co-occurrence matrix (context-distribution smoothing 0.75).
- Two scores per embedding: the cosine of the input vectors (items with similar contexts) and the first-order affinity (item2vec: input vector of the base dot output vector of the candidate; SVD: the two SVD factors, a rank-64 reconstruction of PPMI). Complementary items rarely look alike, so the affinity is the signal we expect to work; both are reported (`item2vec`, `svd`, `item2vec_dot`, `svd_dot`).
- Cold start: a product with no train basket gets the mean of the unit vectors of trained products with the same product type x perceived colour master, else the same product type, else the global mean. Coverage per source is in `<fold>/<split>_emb_manifest.json`; the ranker also sees `base_emb_trained` / `cand_emb_trained` flags.

**Features** (`features.py`) for a (base, candidate) pair: the four embedding scores; `log_lift`, `has_lift`, `log_cocount` (train lift file of build_eval); `log_pop` and the popularity percentile inside the candidate group (trailing 4-week pool window); attribute priors P(candidate product type | base product type) and P(candidate colour master | base colour master), counted over train complementary same-gender basket pairs (both directions) with additive smoothing (alpha 1); same garment group / same section flags; log price ratio (mean train price per product; skipped when the data has no price column); `log_base_train_n`. On L2 also the production components: rule score, "pair dropped by the rule" flag, best colour harmony, and the production blend itself (checked against `baselines.ProductionScorer`).

**Two stages.** *Stage 1* (`candidates.py`): union of the top 50 of each of 7 sources (popularity, lift, item2vec cosine, SVD cosine, item2vec affinity, SVD affinity, attribute prior), interleaved rank by rank and capped at 200, inside the pool that already applies the hard rules (complementary role, same gender). We report stage-1 recall (share of positives retained, of all positives and of those inside the pool): it is the ceiling of any ranker built on it. *Stage 2* (`train_ranker.py`): LightGBM `LGBMRanker(lambdarank)` and a numpy logistic regression (Newton, L2) trained on the stage-1 candidates of the **valid-period** queries: label 1 = co-bought in the basket, 0 = any other candidate; groups = queries; early stopping on a held-out 20% of valid customers (split by customer hash, never inside a customer); queries without a retained positive are dropped from training. Final ranking of a test query = candidates by ranker score, then everything else by popularity (so a missed positive ranks behind all candidates). Single-feature models (`item2vec`, `svd`, `*_dot`, `attr_prior`) rank the full pool; `attr_prior` breaks ties by popularity.

**Leakage rules.** (1) Embeddings, priors, prices, lift and popularity of a split use only data before that split's start; `embeddings.py` aborts if a basket on/after the cutoff reaches the training set. (2) The rankers are trained on valid queries with valid-cutoff features and applied to test queries with test-cutoff features (the test features see the valid period, as for the baselines). (3) Test queries are never used for fitting, early stopping or hyper-parameter choice; hyper-parameters are the frozen config values. (4) Models are per fold and level, no information crosses folds.

**What is reported.** Per fold and level: HitRate@3/@10, NDCG@10, MRR, Recall@10 with 95% bootstrap CIs, subsets (cold-start bases, base role, gender), health (coverage, popularity percentile, colour families, latency incl. features and stage 1), the stage-1 recall table, LightGBM feature importance (gain) and logistic coefficients (`.cache/reco/models/<fold>_<level>/`). `run_models.py --human` re-ranks the owner's graded pool per base with every model (NDCG@3 vs the pool ideal, P@1 'hop'): ~20 bases, one rater, a small-sample sanity check that behaviour is not aesthetics (interview notes section 8); it is never a training signal or a selection criterion. Expect the learned models to improve behavioural metrics, not necessarily the human grades.
