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

## Demo metrics (to measure on the deployed site, spec §10)

| Metric | Target | Result |
|---|---|---|
| Time from "call" click to AI greeting | ≤ 1.5 s | — |
| Barge-in: AI audio stops after user interrupts | ≤ 300 ms | — |
| Call summary visible in admin after hang-up | ≤ 30 s | — |
| Cost per 1-minute demo call (OpenAI usage page) | — | — |
| Concurrent last-unit orders: oversell | 0 | — |
