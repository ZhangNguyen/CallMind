# CallMind — measured results (for CV)

Only numbers that were actually measured, with date and how. Update after every task.

## Build log

| Date | Task | What was measured | Result | How |
|---|---|---|---|---|
| 2026-12-01 | 0 Scaffold | Test suite | 2/2 pass, 1.7 s | `npx vitest run` |
| 2026-12-01 | 1 Contracts + rules | Test suite | 14/14 pass, 1.9 s | `npx vitest run` |
| 2026-12-01 | 2 Catalog source | Source catalog scanned | 105,542 H&M articles / 47,224 products | DuckDB over articles parquet |
| 2026-12-01 | 2 Catalog source | Remote zip read without downloading it | 30 GB zip, 105,187 entries listed in ~7 s via HTTP range requests | `seed/pick_catalog.py` |
| 2026-12-01 | 2 Catalog source | Catalog built | 45 products, 141 color photos, 7.3 MB WebP (800 px), 0 check errors | `npm run seed:pick`, `npm run seed:check` |
| 2026-12-01 | 2 Catalog source | Full pick + download run time | ~6 min | implementer run |
| 2026-12-01 | 3 DB schema | Schema | 7 tables, 6 indexes, CHECK/UNIQUE/FK constraints enforced by tests | `migrations/0001_init.sql` |
| 2026-12-01 | 3 DB schema | Test suite | 19/19 pass, 1.7 s | `npx vitest run` |
| 2026-12-01 | 4 Seed | Vietnamese catalog seed | 45 products, 596 variants, 141 images, 136 SQL statements, 77 KB; stock 0: 30 variants, stock 1: 45; prices 169k-1.099M VND | `npm run seed:build`, SQL queries on the seeded DB |
| 2026-12-01 | 4 Seed | seed:build time / test suite | 0.7 s (byte-identical on rerun) / 24/24 pass, 2.1 s | `npm run seed:build`, `npx vitest run` |
| 2026-12-01 | 4b Enrichment | English copy + tags for the catalog | 45/45 products with English name, 3-6 tags per language; seasons: 20 summer, 21 year-round, 4 winter (all jackets/coats); roles: 19 top, 11 bottom, 7 dress, 8 outer | `seed/products.vi.json` |
| 2026-12-01 | 4b Enrichment | Rule-based outfit pairs (static filters + rule_score) | 500 `outfit_pairs` rows, avg 11.1 partners per product (min 4, max 20), mean rule_score 0.70; seed 135 KB, 141 statements, byte-identical on rerun | `npm run seed:build`, wrangler local D1 |
| 2026-12-01 | 4b Enrichment | Test suite | 39/39 pass, 2.5 s (color harmony: 5 kinds + neutral-by-name; pair rule filters/score) | `npx vitest run` |
| 2026-12-01 | 4d Catalog 300 | Candidate scan | 55,745 articles (Solid/Melange/Denim, no Mama, Underwear section only for pyjamas/swimwear, no multipacks) scanned, 14,439 candidate products with a photo in the zip, in 4 s | `npm run seed:pick` |
| 2026-12-01 | 4d Catalog 300 | Catalog picked | 300 products (44 of the old 45 kept + 256 new): ao-thun 20m/25w, ao-so-mi 18/17, quan 28/27, vay-dam 0/45, ao-khoac 15/15, ao-len 12/18, jumpsuit 0/15, legging 0/15, do-boi 4/11, do-ngu 5/10 | `npm run seed:pick` |
| 2026-12-01 | 4d Catalog 300 | Photos | 751 WebP total (614 added, 4 deleted vs the original 141), 33.1 MB, 0 replaced for bad photos | `npm run seed:pick` |
| 2026-12-01 | 4d Catalog 300 | Pick + download run time / check | ~8 min first run (435 s, 6 parallel range readers) + ~1 min fix-round rerun / 300 products checked, 0 errors | `npm run seed:pick`, `npm run seed:check` |
| 2026-12-01 | 4d Catalog 300 | Test suite | 45/45 pass, 2.1 s | `npx vitest run` |
| 2026-12-01 | 4e Content 300 | Products written | 256 new entries by 3 Sonnet writers in parallel (86/86/84, ~5 min wall clock), merged with 44 existing; 300/300 have VI+EN names, descriptions, tags | `npm run seed:build` |
| 2026-12-01 | 4e Content 300 | Category fixes | 13 of 300 products (4.3%) re-sorted from description + photo (e.g. dresses picked as T-shirts); final ao-thun 43, ao-so-mi 34, quan 55, vay-dam 47, ao-khoac 30, ao-len 30, jumpsuit 16, legging 14, do-boi 15, do-ngu 16 | local D1 query |
| 2026-12-01 | 4e Content 300 | Review | 30-entry sample review: 20 unsupported "breathable" tags, body claims in 11 products and 21 "thick" (weight) wordings found and removed; build now fails on a breathable tag without an airy fabric in the source | task review + `npm run seed:build` |
| 2026-12-01 | 4e Content 300 | Seed / tests | 1068 SQL statements, 16,644 outfit pairs; 26 winter products; 47/47 tests pass in 2.2 s | `npx vitest run` |
| 2026-12-01 | 4c Co-purchase | Transactions scanned | 31,788,324 H&M transactions (7 parquet files, 0.88 GB downloaded over HTTPS in 131 s) scanned in 1.5 s with DuckDB; lift denominator = all 9,080,179 (customer, day) baskets (2,882,373 in Nov-Feb) | `npm run seed:cobuy` |
| 2026-12-01 | 4c Co-purchase | Minimum support N | N = 3 baskets: 304 pairs kept of 1,024 candidates (N=1: 72% of products covered but single-basket lifts are noise; N=5 would cover only 32%) | `npm run seed:cobuy` |
| 2026-12-01 | 4c Co-purchase | Lift distribution (304 pairs) | min 0.31, median 6.11, max 62,300; 32 pairs (11%) below 1 | `npm run seed:cobuy` |
| 2026-12-01 | 4c Co-purchase | Products with >=1 partner | 134 of 300 (45%) | `npm run seed:cobuy` |
| 2026-12-02 | 5 Catalog list API | Tests / D1 calls | 62/62 tests pass in 3.5 s (15 new); a list request makes 2 D1 round trips (batch of page+count, batch of variants+images), +1 small query only when `color` is set | `npx vitest run` |
| 2026-12-02 | 6 Catalog detail API | Tests / D1 calls | 73/73 tests pass in 3.9 s (11 new; 10 deliberate code breaks each turned exactly one test red); product detail = 1 D1 batch (product + variants + images); R2 images served with 1-year immutable cache | `npx vitest run` |
| 2026-12-02 | 6b Outfit API | Coverage / speed | 269 of 300 products (90%) get >=1 outfit suggestion; 1 D1 round trip per request (one batch: base, partners, variants, images); ~6.6 ms per request in the local test runtime | local D1 sweep over all products, `npx vitest run` |
| 2026-12-02 | 6b Outfit API | Reason mix (790 suggested items) | neutral colour 85%, shared occasion 9%, co-purchase 4%, tone-on-tone 2% | local D1 sweep |
| 2026-12-02 | 6b Outfit API | Hand check of top pick, 10 products / 8 categories | 9/10 sensible, 1 weak (pink cardigan + dark-red ripped jeans); 0 gender mixes, 0 same-role repeats in 30 items | manual review of endpoint output |
| 2026-12-02 | 6b Outfit API | Tests | 89/89 pass in 5.5 s (18 new) | `npx vitest run` |
| 2026-12-02 | 7 Orders API | Oversell (local) | 0: two concurrent orders for the last unit → `[201, 409]`, stock ends at 0, loser leaves no rows; stable over 8 runs; race path also forced deterministically (stock drained between read and write) | `npx vitest run worker/test/orders.create.test.ts` |
| 2026-12-02 | 7 Orders API | D1 calls / tests | order = 2 D1 round trips (read batch: variants + call; write batch: order + items + stock updates, one transaction); 105/105 tests pass in 6.2 s (16 new) | `npx vitest run` |
| 2026-12-02 | 8 Order lookup | Tests / D1 calls | 113/113 tests pass in 7.1 s (8 new); lookup = 1 D1 round trip (order + items batch); unknown code, wrong phone and missing phone return a byte-identical 404, so order existence does not leak | `npx vitest run` |
| 2026-12-02 | 9 Design system | Accessibility / tests / photos | revised to the voice-first "Sợi chỉ" palette (owner decision 2026-12-02): every text pair meets WCAG AA on the lilac-mist background and on paper (body 5.69–17.16:1, stylist blue 8.91:1, number tags 5.17–9.58:1, control borders 4.02–4.82:1); focus ring on every control; global reduced-motion rule; photo backdrops sampled on all 751 images (88 pure white, rest #E5E4E3–#EDEAE9, all 663 grey ones 2:3) | node WCAG script, Pillow corner sampling, `npx vitest run`, `npx vite build` |
| 2026-12-02 | 10 Commerce components | Tests / CSS | 132/132 tests pass (12 new: size stock states and names, asked ring and description, card price/tag/aria-current/description, photo crossfade incl. A→B→C, A→B→A and timer fallback, compact dimming, colour chips aria-pressed, tag colours); highlight ring ink + tag colour so the state clears 3:1 on mist; built CSS 24.38 kB (5.63 kB gzip) | `npx vitest run`, `npx tsc -b`, `npx vite build` |
| 2026-12-02 | 11 Stage motion + styleguide | Tests / bundle / motion | 136/136 tests pass (4 new: reduced motion opacity-only + no thread, stagger 0/150/300 ms, exit completes via onExitComplete, thread path removed after fade); Motion 14.14.0 (LazyMotion + domMax, needed for layout/FLIP) lives only in the lazy `/styleguide` chunk: 162.2 kB (55.0 kB gzip); main JS 256.5 → 258.5 kB (81.6 → 82.3 kB gzip, +lazy-route stub); reduced motion measured in Chromium: 3 opacity-only 200 ms animations, delays 0/150/300 ms, 0 thread paths | `npx vitest run`, `npx vite build`, `document.getAnimations()` in the browser pane |
| 2026-12-02 | 11 Styleguide thread fix | Alignment / tests | 3/3 ink threads started within 0.001 CSS px of the spool centre on initial load, after scrolling during the exit or draw, and on replay after scrolling or resizing; 141/141 tests pass in 7.47 s | Chromium SVG screen-coordinate probe, `npx vitest run`, `npx tsc -b` |
| 2026-12-02 | 11b i18n | Tests / copy | 144/144 tests pass in 8.1 s (3 new: toggle switches text + `<html lang>`, choice survives reload and throwing storage, `{vars}` interpolation); 44 UI-copy keys in VI and EN, EN typed against VI so a missing key fails `tsc -b`; /styleguide has no hard-coded UI copy left (product fixtures only) | `npx vitest run`, `npx tsc -b`, browser pane click on EN (`<html lang>` and `cm_lang` both `en`) |
| 2026-12-02 | 12 Client API + stores | Tests / size | 153/153 pass in 6.6 s (9 new: cart merge capped at 10, cart reload + throwing storage, subtotal, ApiRequestError with server code and `lang`, showResults 6/3/matched-colour image, showMore once, highlight bounds, setColor unknown colour, set word per view); 6 `word.*` keys in VI and EN; `tsc -b` clean; 5 source files 317 lines | `npx vitest run`, `npx tsc -b`, `wc -l` |
| 2026-12-02 | 13 Stage shell + welcome | Tests / a11y / bundle | 160/160 tests pass in 9.3 s (7 new: bag pill count+subtotal opens sheet, sheet focus trap + Esc returns focus to pill, typed line T/ignore-in-field/Esc, typed search calls `listProducts({q})` → results view, announcer keeps last 6, set word aria-hidden, no tool panel); `tsc -b` clean; 375 px: no horizontal scroll (scrollWidth 375), 0 console errors, typed "áo sơ mi trắng" against local API → 6 results announced; main JS 258.5 → 436.4 kB (82.3 → 142.5 kB gzip) because Motion now ships with the shop stage | `npx vitest run`, `npx tsc -b`, `npx vite build`, browser pane at 375x812 and 1280x800 |
| 2026-12-02 | 15 Results + focus views | Tests / layout / flow | 170/170 tests pass in 7.9 s (9 new: ≤3 cards with tags + "more" line + 3 ink threads, search colour image, tap card 2 → API sizes/stock + cards stay as strip, leaving cards vanish before an off-stage focus appears, colour chip photo swap, stock-0 size disabled, add-to-bag exact variant + colorHex, any cart add flies + bumps the bag, reduced motion 0 threads and no flight); `tsc -b` clean; 375 px: 3 cards 105 px wide, no horizontal scroll (scrollWidth 375), focus view fits the stage (scrollHeight 656 = height), strip FLIPs to 54x81 px thumbnails, photo zoom starts from the card (measured mid-zoom transform scale 0.795); local API flow typed "so mi trang" → card 2 → đen → L → cart line variant 3013, colorHex #111111 | `npx vitest run`, `npx tsc -b`, browser pane at 375x812 and 1150x657 (DOM rects) |

## Demo metrics (to measure on the deployed site, spec §10)

| Metric | Target | Result |
|---|---|---|
| Time from "call" click to AI greeting | ≤ 1.5 s | — |
| Barge-in: AI audio stops after user interrupts | ≤ 300 ms | — |
| Call summary visible in admin after hang-up | ≤ 30 s | — |
| Cost per 1-minute demo call (OpenAI usage page) | — | — |
| Concurrent last-unit orders: oversell | 0 | — |
