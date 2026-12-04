# Search benchmark (2026-12-02)

32 shopper requests with known right answers, run against the local catalog (300 products, local D1) and the local API.
Cases: `bench/search/cases.json` · runner: `bench/search/run.py` · model calls: `bench/search/model-args.json`.

## How it is scored

- **Right answer** per case = a rule over the catalog (category, gender, colour family, season, occasion, price, words in name/tags). Example: "áo khoác mùa đông" = category `ao-khoac` and winter (seasons has `mua-dong`, or `quanh-nam` for coats and knits).
- **Pass** = at least 2 of the 3 cards on screen are right. For "we do not sell it" cases (shoes, bags, sunglasses) pass = nothing on screen.
- **P@3** = share of the 3 on-screen cards that are right. **R@12** = right items in the first 12 / min(12, all right items).
- Levels: 1 simple (7), 2 two-three filters (9), 3 synonyms / colour families / vague words (7), 4 needs outside the filters (4), 5 not sold (3), English (2).

## Modes

| Mode | What it sends |
|---|---|
| `bm25_raw` | whole sentence, BM25 only (same SQL as `listProducts`, Jev off) |
| `api_raw` | whole sentence as `q`, no filters (BM25 top 30 + Jev rerank) |
| `api_ideal` | the call a good stylist model should make (`ideal` in the cases) |
| `model` | the `search_products` calls gpt-realtime-2.1 really made: one fresh call per case, Vietnamese text in, Codex route |

## Results

| Mode | Pass | P@3 | Hit@3 | R@12 | 0 results while right items exist | Median ms |
|---|---|---|---|---|---|---|
| bm25_raw | 17/32 | 0.54 | 0.76 | 0.60 | 0 | 1 |
| api_raw (BM25 + Jev) | 29/32 | 0.84 | 0.90 | 0.66 | 2 | 1261 |
| api_ideal | 30/32 | 0.90 | 0.93 | 0.74 | 2 | 1100 |
| **model (end to end)** | **13/32** | **0.32** | **0.34** | **0.24** | **19** | — |

Pass by level:

| Level | Cases | bm25_raw | api_raw | api_ideal |
|---|---|---|---|---|
| 1 simple | 7 | 6 | 7 | 7 |
| 2 filters | 9 | 4 | 8 | 9 |
| 3 synonyms | 7 | 4 | 6 | 6 |
| 4 outside filters | 4 | 1 | 3 | 3 |
| 5 not sold | 3 | 1 | 3 | 3 |
| English | 2 | 1 | 2 | 2 |

Jev median latency here is ~1.1-1.3 s per search (the in-call search measured 2.4 s in Task 25). Jev output varies a little between identical calls (13 vs 14 items for the same query).

## What fails

### The search engine (BM25 + Jev) is good
Jev lifts BM25 from 17 to 29-30 passes; it fixes colour words, "đồ tập gym", English queries and drops junk for things we do not sell. Its two misses:
- **L3-07 "áo croptop"**: the catalog has almost no crop tops; 0 results is honest.
- **L4-01 "đồ đi làm cho mùa đông màu trắng xanh không quá dài"**: the `season=mua-dong` filter is exact and only 26 products carry it; with `occasion=di-lam` the hard filters leave nothing for Jev to judge.

### The voice model is the bottleneck (13/32)
1. **It asks instead of searching: 16/32 cases had no search at all.** Even "áo sơ mi trắng nam", "váy màu đen", "áo hoodie", "đồ bơi nữ" got "cho dịp nào?" or "tầm giá bao nhiêu?". Often it first says "để mình tìm nhanh" and then asks without calling the tool.
2. **Category names break the filter: 3 of the 4 failed searches.** The model sends `category: "đồ ngủ" | "đầm" | "jacket"`; the API only matches the slug (`c.slug = ?`), so it returns 0 although the tool description says "Category name or slug".
3. **Compound colour: L4-01** sent `color: "trắng xanh"`; colour matching is exact on the stored name, so 0. "xanh" alone also matches nothing (stored names are "xanh navy", "xanh rêu", ...).
4. **Not-sold items:** for shoes and bags it searched, got 0, and offered "giày casual / sneaker" instead of saying the shop sells clothes only. For sunglasses it asked "dùng dịp nào?".

When the model does search, its filters are good: 12 of 16 searches passed, and it mapped "dưới năm trăm nghìn", "mùa đông", "đi làm", "tập gym", "đám cưới -> du-tiec, thoáng mát -> mua-he" correctly.

## Soft handling: proposed design

Split what the shopper says into **hard** needs (gender, product type, budget) and **soft** needs (season, occasion, colour, length, warmth, style). Hard needs filter; soft needs rank and may be relaxed.

1. **Search first, ask after.** Prompt rule: any product type or need -> call `search_products` in the same turn; ask at most one question, after the cards are on screen. Never say "để mình tìm" without calling the tool.
2. **Category accepts names.** Server resolves `category` by accent-free slug or name (both languages, plus a few synonyms: đầm=váy, jacket=áo khoác); an unknown category is dropped and its word stays in `q`.
3. **Colours as families and lists.** `color` accepts several colours and families: "trắng xanh" -> any colour starting with "trắng" or "xanh"; "không phải trắng" -> `exclude_color`.
4. **Words the filters cannot hold go to `q`** ("không quá dài", "ấm", "thoáng", "lịch sự"). Jev reads details and the photo, so it judges length and warmth softly.
5. **Relax ladder on the server when fewer than 3 results:** colour family -> drop colour -> season includes `quanh-nam` -> drop season -> drop occasion. Never relax gender, product type or budget. The tool returns `relaxed: ["season", ...]` and the model says it plainly: "Không có đúng màu trắng xanh, mình đưa mẫu trắng gần nhất nhé."
6. **Not sold:** when the request names a product type the shop has no category for, the tool answers "Cửa hàng chỉ bán quần áo (áo, quần, váy, đồ ngủ, đồ bơi...)", so the model says so instead of inventing sneakers.

For the L4-01 example this becomes: `occasion=di-lam, season=mua-dong, color=[trắng, xanh], q="ngắn ấm đi làm"`; season relaxes to include all-year coats and knits, colour stays a family, and Jev drops long coats from the photos.

## Re-run

```
PYTHONIOENCODING=utf-8 python bench/search/run.py --modes bm25_raw,api_raw,api_ideal,model
```
Needs the dev server on :5199 (`api_*` modes call Jev through OpenRouter, ~60 paid calls). The `model` mode replays `bench/search/model-args.json`; to refresh it, drive the voice session with each case's `say` and record the `search_products` args from `useVoice.toolLog`.
Note: on Windows, Git Bash `curl --data-urlencode` sends Latin-1 (`đông` -> `d%f4ng`) and gives wrong results; use the Python runner or a browser.
