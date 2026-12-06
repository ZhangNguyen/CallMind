# Interview notes: decisions, difficulties, likely questions

Kept up to date by Claude during the build. Every number here comes from `docs/cv-metrics.md`, the benches, or the code; "not measured yet" means exactly that. Update this file whenever a decision or a number changes.

## 1. The project in one paragraph

CallMind is a voice-first fashion shop (Vietnamese/English) on one Cloudflare Worker: React SPA + Hono API + D1 (SQLite) + R2. The customer talks to an OpenAI Realtime voice model (`gpt-realtime-2.1`, WebRTC) that drives one "stage" on screen: search results (3 numbered cards), product focus, outfit combos, bag, a checkout card read back aloud, order lookup. Catalogue: 300 real H&M products with AI-written Vietnamese/English content. Search is BM25 (SQLite FTS5) plus an LLM reranker (Jev). Outfit recommendations are an explainable hybrid: rules + colour harmony + co-purchase association rules mined from 31.8M H&M transactions. Admin shows orders, calls, transcripts and a log of every tool call.

## 2. Key decisions and why

| Decision | Why | Trade-off |
|---|---|---|
| Voice model calls the tools itself (voice-only), not voice + a separate "brain" agent (2026-12-03) | The agent hop cost 1.6-6.0 s per turn; screen tools in the browser take 0-90 ms | The realtime model must fill tool parameters well, so validation and mapping moved into code |
| Tools never expose product ids; they take the number printed on a card, "the open item" or a bag line number | The model only talks about what the customer sees, so it cannot refer to an invisible item | Every tool resolves positions in the browser |
| Tool results and the screen context list only the cards on screen (+ a count of hidden ones) | The voice read card 4 while the UI showed 1-3; derived from the same `shownCards()` the UI renders, so speech and UI agree by construction | "Cheapest of all" questions must go through `refine_results` (sort/filter onto the screen) first |
| Static instructions; the screen is one system item replaced on every change | Re-sending instructions on every screen change busted the prompt cache for the whole conversation | Deleting the old item busts the cache only for the short tail after it |
| Gates in code, not only in the prompt (size heard, exact colour match, checkout card open + bag unchanged since read-back) | Prompts are followed most of the time; money and wrong items need "always" | A little latency (size waits up to 1.5 s for a late transcript) |
| One source of truth for the reply language (the shop's VI/EN setting), auto-switched from the customer's words, and `speak` attached to every tool result | The model mixed languages between its holding line and its post-tool answer | Detection is a heuristic word list (tested) |
| Outfit = algorithms only, no trained model, no LLM picking items (2026-12-01) | Explainable, fast (~6.6 ms), no own user data to train on | Weights were set by hand; evaluation still to do (see section 5) |

## 3. Difficulties and how they were solved (with numbers)

1. **Two-tier latency.** Agent turns 1.6-6.0 s vs screen tools 0-90 ms → moved to voice-only. Prompt + tools now 23,416 chars (budget 26,000; realtime instructions+tools cap is about 16k tokens).
2. **Voice model asked instead of searching.** Old end-to-end search bench: 13/32 (it searched in only 16/32 cases, and sent category names the API could not read). Fixes: category is an enum of the 10 slugs, gender is enforced by the tool (it returns a question), "search right away" rule. *Re-measurement pending* (`bench/search/record.js`).
3. **Language mixing.** Each turn had two responses (holding line before the tool, answer after it) and they disagreed in 3 of 6 probe turns. Fix: language from the shop setting + `speak` in every tool result + holding lines only before slow tools. Result: 1/106 turns wrong, then 0 after fixing short English commands ("open number 1").
4. **Speech/UI mismatch.** Tool returned 6 items, screen showed 3, voice read item 4. Fix: tools return only what is on screen. Result: 0 replies naming a hidden card in 106 turns.
5. **Wrong "cheapest".** Voice compared only the 3 visible cards (said 389k; real cheapest 259k). Fix: hard prompt rule + `partial` flag + tool description; 4/4 correct after.
6. **Wrong colour / added to bag without size.** Fix: exact colour resolution in code (vi or en names, ~67 shop colour names, no fuzzy match, so "xanh nhạt" can never become "hồng nhạt"); `add_to_cart` refuses until the customer said the size (whole-token match, "XL" ≠ "L").
7. **Checkout safety holes.** Leaving checkout kept the confirmation card open, so `place_order` could pass from another screen; bag edits after the read-back were not detected. Fix: any view change closes the card (central `set` wrapper), bag signature checked at `place_order`.
8. **Benchmark artefact.** A reasoning model starts speaking > 2.5 s after a line, so the bench merged turns. Fix: wait for the response to start, then for 3 s of quiet.
9. **Prompt cache.** After making the prefix static: 75-97% of input tokens cached from the second turn on (cached input costs 1/10).

Live bench status (typed lines, Codex route): 29 scenarios / 106 turns → 94 pass, 6 skip (catalogue lacks the case), 6 fail (3 over-strict checks); after fixes the re-run of affected scenarios was 33 turns, 0 fail. New hard scenarios (combo budget, style, negation, bag swap, free shipping, size advice) are written but **not run yet**.

## 4. Search

BM25 over accent-stripped Vietnamese/English text (name weighted 10x), top 30 → Jev reranker. 32-case benchmark with rule-based right answers: BM25 only 17/32 (P@3 0.54) → BM25 + Jev 29/32 (P@3 0.84) → ideal tool call 30/32 (P@3 0.90). Median Jev latency ~1.1-1.3 s.

## 5. Recommendation (outfits)

**Algorithm (hybrid, explainable):**
1. Knowledge-based rules: same gender, complementary roles (top↔bottom, + optional outer; dress → outer; outer → top+bottom or dress), in stock, never two patterned items; `rule_score` from shared occasion, season, formality gap.
2. Colour harmony on the HSL wheel: tone-on-tone, analogous, complementary, neutrals handled separately.
3. Co-purchase association rules: same customer + same day baskets over 31,788,324 H&M transactions (DuckDB, 1.5 s), lift = P(A∧B)/(P(A)P(B)), min support 3 baskets (304 pairs kept of 1,024; N=1 covers 72% but is noise, N=5 only 32%), winter items counted only Nov-Feb.
4. Blend `0.4·rule + 0.3·colour + 0.3·log-lift-normalised`; complete combos; greedy selection so no top/bottom/dress repeats across combos (MMR-style diversity). Budget constraint (`max_total`) and "no jacket" option added 2026-12-03.

**Measured:** 90% of products get ≥ 1 suggestion; hand check of 10 products: 9 sensible, 1 weak; 0 gender mixes; ~6.6 ms per request.

**Honest weaknesses (expect questions here):**
- Weights are hand-set; no baseline or ablation yet.
- Co-purchase covers only 134/300 products (45%) and drives only 4% of the shown reasons (85% are "neutral colour"): in practice the system runs mostly on rules + colour.
- `formality`, `role`, `season`, `occasions` were labelled by LLM agents from H&M attributes and photos; only a 30-item sample was reviewed. Example doubt: "Áo sơ mi nam cotton dễ ủi" labelled formal (3).
- The `style` filter matches one formality level exactly (too strict: formal women's dresses = 1 item). Fix planned: smart = formality ≥ 2.
- Co-purchase is a proxy for "looks good together", not the same thing.

**Planned (see conversation 2026-12-04):** time-split offline eval (HitRate/NDCG@K vs random/popularity/ablations), hierarchical back-off of co-purchase to product-type × colour-group over all 105k H&M articles (coverage 45% → ~100%, cold start), weight tuning on a validation period, label audit, session-aware re-ranking (size in stock, liked/disliked colours, bag contents), blind vision-LLM judge with owner agreement check.

## 6. Likely interview questions (short answers)

- **Why not just let the LLM recommend outfits?** Non-deterministic, can invent items, hard to evaluate and explain; the LLM turns speech into a call, the algorithm picks real in-stock items in ~7 ms.
- **How do you know the recommender is good?** Today: coverage, constraint checks, a 10-item hand check. That is weak; the time-split offline eval with baselines is the next step (section 5). Be honest that numbers before that are qualitative.
- **Why association rules and not collaborative filtering / embeddings?** No own users; H&M transactions give co-purchase, and lift is explainable ("customers often buy these together"). Upgrade path: item2vec/ALS embeddings or a two-stage candidate + LightGBM ranker, as in the H&M Kaggle solutions.
- **What is lift and why min support 3?** Lift > 1 means bought together more than chance. With 1 basket, lifts are noise (extreme values up to 62,300); 3 keeps 304 pairs and 45% coverage, 5 would keep 32%.
- **Cold start?** New products have no co-purchase: weight re-spreads to rules + colour today; back-off by product type × colour planned.
- **How do you stop the voice from hallucinating prices or items?** It only sees on-screen cards and tool results; prices/stock come only from tools; ids never reach the model; exact colour match; checkout gates in code.
- **Why voice-only instead of an agent?** Latency (1.6-6 s per agent turn) and two prompts drifting apart; measured trade-off documented.
- **How do you evaluate a voice agent?** Multi-turn scripted scenarios run through a live session with a fake mic and typed lines; each turn checks stage state, tool calls and the spoken language. Limitation: typed lines do not test speech recognition errors.
- **Cost control?** Static prefix → 75-97% cached input; prompt + tools budget checked by a script; call capped at 10 min; retention-ratio truncation.
- **Security?** API key only on the Worker (60 s client secret for the browser); code mode (when it existed) ran in a sandboxed Web Worker with network globals removed and a CSP; tool inputs validated by zod; checkout re-validated server-side (prices recomputed, atomic stock).
- **What would you do with more time?** Recommendation eval + back-off; re-run the search bench end to end; test with real speech (accents, noise).

## 7. Known limitations to state up front

- Benches use typed lines, not real audio.
- Many numbers were measured on the owner's dev route (Codex quota), not production.
- `tsc`/`vitest` for the 2026-12-03 voice-only changes were written but had not been run when this file was created.

## 8. Human-judged evaluation of the outfit recommender (2026-12-04)

- Method: pooled graded relevance (TREC-style). For 20 shop bases, candidates pooled from 5 systems (production, co-purchase, colour-only, rule-only, random), shuffled, sources hidden; the owner graded each partner hợp/tạm/không (2/1/0). Why not A/B vs random: a random baseline is too weak, two options cannot reveal better items outside both, and 'better than' is not 'good'.
- Result (118 judgments): production 69% 'hợp', NDCG@3 0.76 (best); rule-only 78% 'hợp' on its top 2; random valid 56% (the hard rules alone already make many outfits acceptable); colour-only 47%; co-purchase 46%.
- Lessons: (1) colour harmony alone is no better than random for this rater, so its 0.3 weight is suspect; (2) co-purchase (what H&M customers buy together) is not what looks good together: behaviour and aesthetics are different targets; (3) 27 of 64 good items were outside production's top 3, so recall can improve; (4) one rater and small n: confidence intervals overlap, so claim the NDCG gap, not the precision gaps.
- Expected question: 'Is your rater biased?' Yes, one person's taste; plan: 1-2 more raters on 5 bases to measure agreement (Cohen's kappa), then a vision-LLM judge only if it agrees with humans.

## 9. Offline evaluation and learned models (2026-12-04)

- Test set: time-split on H&M transactions, two folds (summer 2020, winter 2019-20), queries = (customer, day, base product), positives = complementary-role products in the same-day basket, full ranking over all candidates (no negative sampling), bootstrap CIs; L1 = all H&M products, L2 = the 300 shop products.
- Models: two-stage = stage 1 union of popularity, lift, item2vec, SVD-PPMI, attribute priors (top 50 each, cap 200; stage-1 recall 0.43 on L1, 1.0 on L2); stage 2 LightGBM LambdaRank and a logistic-regression ranker trained on the validation period with features from before it.
- Results: the learned ranker beats every baseline on predicting co-purchase (L1 HitRate@10 0.194 vs popularity 0.147; L2 HitRate@3 0.568 vs 0.492). Logistic regression matches or beats LightGBM: with ~10 strong features a linear model is enough. The rule-based production scorer is no better than random at predicting purchases (0.04-0.09) but is the best on the owner's aesthetic labels (NDCG@3 0.767 vs ranker 0.63-0.69).
- Lesson to tell: behaviour and aesthetics are different targets; a purchase-trained ranker learns popularity (coverage@10 only 10-13%, popularity percentile 0.99). The fix is a blend: ranker for 'will they buy it' + rule score for 'does it look right', tuned with cross-validation on human labels, plus a popularity penalty.
- Expected questions: Why logistic beats LightGBM? Few features, linear relations, limited training queries. Why is stage-1 recall only 0.43 on L1? 3,400 candidates per query and many one-off products; it caps the ranker, so better candidate sources are the next lever. Is HitRate@10 of 0.19 good? Random is 0.006 on ~3,400 candidates; H&M Kaggle MAP@12 scores were ~0.03 for a harder task (next purchases, not same-basket complements).

## 10. v2 recommender: blend of ranker and rules (2026-12-04)

- Score = 0.5·z(logistic ranker) + 0.5·z(rule score); z-scores within each base's candidate list so the two scales are comparable; the runtime formula has no popularity term (a popularity penalty λ was in the offline grid, the selection picked 0, and the owner dropped it from the runtime on 2026-12-04).
- Selection without peeking: 55 (α, λ) configs; feasible = validation HitRate@3 at least the popularity baseline; pick the best human NDCG@3 by leave-one-base-out; test reported once at the end.
- Result: purchase prediction 10x better than v1 (HitRate@3 0.042 → 0.445 summer, 0.087 → 0.507 winter) while keeping v1's aesthetics (human NDCG@3 0.767 → 0.774) and twice the catalogue coverage of the ranker alone (0.50 vs 0.34). It gives up some HitRate vs the pure ranker (0.568): a deliberate trade-off.
- Shipped behind a switch: `?algo=v1|v2` and env `OUTFIT_ALGO` (default v1), ranker scores precomputed offline into D1 (migration 0005), runtime stays a table lookup + blend.
- Expected questions: Why not just ship the ranker? It optimises 'bought together', which here means 'popular', and looks worse to a human. Why λ = 0? The rule half already counters popularity (percentile 0.70 vs 0.85); a penalty cost more HitRate than it bought in human NDCG on 18 bases. How confident? Offline CIs are tight; the human part is one rater and wide (0.65-0.90).

## 11. Graph recommender (2026-12-07): what replaced the hand-weighted outfit scorer

**Pipeline.** The shop is now H&M's English catalog (6,200 products, USD). Offline, 9.08M same-day baskets become a co-purchase graph (lift >= 2, same gender, role pairs top-bottom/top-outer/bottom-outer/dress-outer; 118k edges), a node2vec embedding (32-d, time-split link AUC 0.749 vs 0.699 for PPMI-SVD) and per-base candidate pools plus colour-pair lifts. Online, one Worker request does: step 0 (a small LLM picks 3 of 10 style labels, skipped on the voice path where the voice model sends them) -> 20 candidates per slot (graph neighbours first, then embedding neighbours, BM25 if the shopper named something) -> one Jev call per style chain (core piece, then layer) that returns a probability per option -> a duplicate rule so the 3 outfits differ -> cache in D1 (`outfit_cache`). The Worker is a TypeScript port of the Python reference; a golden test shows 50/50 identical outputs on mocked upstream answers.

**Numbers (all in `docs/cv-metrics.md`).**
- Blind judge (gpt-6.2-sol, 80 frozen bases, 240 outfits, 2 runs): wearability 4.13 [4.08, 4.19], defect incidence 25.0% [20.6, 29.2], colour 4.13, context 4.60, novelty 2.58; both pre-registered go floors met (wearability lower bound >= 3.70, defects upper bound <= 33.9%), judge agreement kappa 0.81.
- Text vs photo for Jev (26 non-identical pilot pairs, blind, both orders): same wearability 4.24 vs 4.24, text preferred 32/52, and photos cost 5.3x ($0.0060 vs $0.0011 per request) and about 2x the latency, so Jev gets text only.
- Latency: cold request median 3.47 s / p90 4.23 s on 20 random bases (on the 80-base holdout the split was about 1.9 s Jev + 1.7 s step 0, 5.5 Jev calls), cached 29 ms. Jev cost about $0.0011 per cold request (measured); step 0 adds one small gpt-6-luna call (about 700 tokens), not priced here because it ran on a ChatGPT login. Nothing when cached.
- Reliability: 20/20 live requests, 3 labelled outfits each, 111/111 photo URLs load. A failure is an explicit error with Retry, never a made-up fallback outfit.

**Honest limits to say before being asked.**
1. The judge result is absolute, not paired: the older A1 scorer ran on a different catalog (W 4.13, 23.9% defects), so there is no "better than A1" claim, only "meets the floors".
2. The judge is lenient (it rates generously), so the defect margin to the floor is about 4.5-4.7 points, which is why defects, not the mean, were the gate.
3. Novelty is low (2.58): 276 of 480 outfits have all partners in one colour, so it is safe rather than creative.
4. The layer step drives the defects: 3-piece outfits 29.2% vs 2-piece 20.1%, mostly clutter (double lapels, two hoods, competing waist ties).
5. Co-purchases are a proxy for taste (what people bought together in 2018-2020 H&M data), the judge is an LLM, and there is no real user study. Step 0 and the voice bench subset depend on live models and were not re-run here.
