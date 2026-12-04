# Voice Fashion Shop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A fashion store on one Cloudflare Worker. Customers can shop the whole flow by voice (search → highlight → color → cart → confirm → order), and an admin shows orders and call summaries. Purpose: a CV demo (spec §1).

**Architecture:** React SPA served as Worker static assets, with a Hono API under `/api/*` on the same Worker, backed by D1 for data and R2 for admin-uploaded images (seed photos are static assets). Voice runs browser ↔ OpenAI Realtime over WebRTC through `@openai/agents/realtime`. The Worker only mints a 60 s client secret. Voice tools run in the browser and call the same public API as the UI.

**Tech Stack:** TypeScript, Vite, React, React Router, Tailwind CSS, Zustand, zod, Hono, Cloudflare Workers + D1 + R2 + rate-limit binding, `@cloudflare/vite-plugin`, `@openai/agents`, Vitest 4 + `@cloudflare/vitest-plugin`, Testing Library. One-off catalog script: Python via `uv` (duckdb, pillow).

**Spec:** `docs/superpowers/specs/2026-11-26-voice-fashion-shop-design.md` (read it first; section numbers below refer to it).

## How this plan runs (owner's rules, 2026-12-01)

- **Every task is coded by a Sonnet 5.5 subagent** (`model: "sonnet"`, i.e. `claude-sonnet-5-5`), effort medium. Per-task reviewer: Sonnet. Final whole-branch review: Opus (review only, no coding).
- **Strictly sequential.** One task at a time. No parallel agents.
- **Owner views before commit (owner rule, 2026-12-01).** Implementers never commit. Every "Commit `<msg>`" step below means: leave the changes uncommitted (new files marked with `git add -N` so they show in VS Code's Changes panel) and put the proposed message in the report. Reviews run on `git diff HEAD`. The controller commits with that message only after the owner approves the diff.
- **Layered order:** scaffold → data → API → design system → shop UI → admin → voice → deploy. The voice-first stage (spec §7.10, owner decision 2026-12-02) works by typing and tapping before voice is added.
- **Small diffs:** aim for 200–400 hand-written lines per task. Generated or data files (`package-lock.json`, `seed/seed.sql`, `seed/catalog.json`, images) don't count. If a task grows past ~500 lines, stop and split it; don't cram.
- **Stop after every task.** The controller posts: files changed, line count, and the task's **Bạn kiểm tra** steps, then waits. The owner reviews in VS Code (Source Control → Changes), then says "commit" / "tiếp" (or asks for changes). Generated files to skip while reading: `package-lock.json`, `worker-configuration.d.ts`, `seed/seed.sql`, `seed/catalog.json`, images.
- UI tasks (9–13, 15–17, 21–23, 28–29b) load the `ui-ux-pro-max` and `frontend-design` skills before writing UI and follow `docs/design-system.md` once it exists.
- `shared/contracts.ts` may change after Task 1 only if the task says so in its commit message; never silently.

## Global Constraints

- Prices are integer VND everywhere (`number`, no decimals).
- `SHIPPING_FEE = 30_000`, `FREE_SHIPPING_THRESHOLD = 500_000` (subtotal ≥ threshold → fee 0).
- Order code regex `^CM-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$`.
- VN phone regex `^(0|\+84)(3|5|7|8|9)\d{8}$`.
- `OPENAI_API_KEY`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET` are secrets only (`.dev.vars` locally, `wrangler secret put` in prod), never in `vars`, never in client code. Agents never handle the real key; the owner fills `.dev.vars`.
- `vars`: `VOICE_MODEL="gpt-realtime-2.1"`, `VOICE_NAME="marin"`, `SUMMARY_MODEL` (value verified in Task 24).
- UI copy: Vietnamese (default) and English, always through the `src/i18n` dictionary and `useT()` (spec §7.7), never hard-coded strings in components. Code, identifiers and comments are in English.
- Catalog reads take `lang=vi|en` (default `vi`); contract shapes are the same in both languages (spec §7.7).
- Every `/api` error body is `{ error: string, details?: unknown }` (machine code like `OUT_OF_STOCK`, `VALIDATION`, `NOT_FOUND`, `UNAUTHORIZED`, `RATE_LIMITED`, `UPSTREAM`).
- External API shapes marked **VERIFY** must be checked against official docs before coding. Do not guess.
- Domain: `*.workers.dev` (spec §9.2).

## Review Focus

1. Spoken money ("dưới năm trăm nghìn") must reach the API as `max_price: 500000`. → Task 25 test `search_products passes max_price as integer VND`.
2. "Cái thứ hai" with no list on screen, or position > list length → the tool returns an error sentence the AI can say, and the UI doesn't crash. → Task 26 test `highlight_product out of range returns error text`.
3. Two buyers take the last unit at the same time → exactly one 201, one 409, and stock never goes negative. → Task 7 test `concurrent orders on last unit: one succeeds`.
4. A tampered client price/total is ignored. The server recomputes. → Task 7 test `ignores client-sent prices`.
5. Mic denied / network drop / user closes tab mid-call → the UI returns to idle with a message (mic denied opens the typed line), and the call is ended with its partial transcript (via `sendBeacon` on `pagehide`). → Task 28 test `mic permission denied opens the typed line and stays idle`; Task 24 test `end call twice returns 409`.
6. OpenAI budget cap hit → `/api/voice/session` returns 502 `UPSTREAM` → the UI shows "Demo giọng nói đang tạm dừng", offers "Xem demo tự chạy" and the typed search, and the shop still works by typing and tapping (spec §7.5). → Task 28 test `upstream error shows paused message and the typed search`; Task 29b test `paused state offers watch the demo`.
7. The replay must never create an order. → Task 29b test `replay never calls createOrder`.

## Task list

| # | Task | Layer | Depends on |
|---|---|---|---|
| 0 | Scaffold + health endpoint | setup | — |
| 1 | Shared contracts + rules | setup | 0 |
| 2 | Catalog source: H&M picks + photos | data | 0 |
| 3 | DB schema + test helper | data | 1 |
| 4 | Seed: Vietnamese catalog → seed.sql | data | 2, 3 |
| 4b | Catalog enrichment: English, tags, roles, outfit_pairs (migration 0002) | data | 4 |
| 4d | Catalog 300: re-pick + photos (spec §7.9) | data | 4b |
| 4e | Content for 300 products (3 parallel Sonnet agents) + merge | data | 4d |
| 4c | Co-purchase pairs from H&M transactions (association rules) | data | 4e |
| 5 | Catalog API: product list + filters (+ season, lang) | API | 4b |
| 6 | Catalog API: detail, by-id, categories | API | 5 |
| 6b | Outfit API (rules + color harmony + co-purchase blend, MMR) | API | 4c, 6 |
| 7 | Orders API: create with atomic stock | API | 4 |
| 8 | Orders API: lookup + restock helper | API | 7 |
| 9 | Design tokens + base controls | design | 1 |
| 10 | Commerce components (Price, tag, colour/size chips, print card) | design | 9 |
| 11 | Stage motion + /styleguide | design | 10 |
| 11b | i18n: dictionary, useT, language toggle | design | 11 |
| 12 | Client API + cart store + stage store/actions | shop | 6b, 8, 11b |
| 13 | Stage shell (top bar, dock, bag, typed line) + welcome | shop | 11, 12 |
| 14 | ~~Listing + search page~~ dropped 2026-12-02 | — | — |
| 15 | Results + focus views | shop | 13 |
| 15b | Search ranking: BM25 (FTS5) + Jev rerank, stage paging by 3 | API + shop | 15 |
| 16 | Outfit + bag + checkout card | shop | 15b |
| 17 | Order success + order lookup | shop | 16 |
| 18 | Admin API: auth + stats | admin | 8 |
| 19 | Admin API: products + image upload | admin | 18 |
| 20 | Admin API: orders + calls | admin | 19 |
| 21 | Admin UI: layout, login, dashboard | admin | 11, 20 |
| 22 | Admin UI: products | admin | 21 |
| 23 | Admin UI: orders + calls | admin | 22 |
| 24 | Voice API: session + end call + summary | voice | 20 |
| 25 | Voice core: store, tool log, data tools (+ lookup_order) | voice | 17, 24 |
| 26 | Voice core: UI tools, tap bridge, prompt | voice | 25 |
| 27 | Voice session wiring + real-API spike | voice | 26 |
| 27b | Brain agent: voice speaks, gpt-6.1-terra decides (spec §7.12) | voice | 27 |
| 27c | Voice-led: voice talks and acts on screen, luna picker agent fetches (spec §7.13) | voice | 27b |
| V0-V5 | Voice-only stylist, no picker agent (spec §7.14), see `2026-12-03-voice-only.md` | voice | 27c |
| 28 | Voice UI: orb, subtitles, dock | voice | 27 |
| 29 | Voice UI: read-back highlight, tool log hand-off | voice | 28 |
| 29b | "Watch the demo" replay | voice | 29 |
| 30 | Deploy + demo script | ship | all |

---

### Task 0: Scaffold + health endpoint

**Files:** Create (mostly generated) `package.json`, `vite.config.ts`, `wrangler.jsonc`, `tsconfig.json`, `vitest.config.ts`, `.gitignore`, `.dev.vars.example`, `index.html`, `src/main.tsx`, `src/App.tsx`, `src/shop/routes.tsx` (stub), `src/admin/routes.tsx` (stub), `worker/index.ts`, `worker/routes/{catalog,orders,admin,voice}.ts` (empty Hono routers), `worker/env.ts`, `worker/test/health.test.ts`

**Interfaces:**
- `app` (Hono) exported default from `worker/index.ts`, already mounting all four route modules, so later tasks only edit their own route file.
- `src/App.tsx` mounts `<ShopRoutes/>` and `<AdminRoutes/>` under `/admin/*`.
- `Env` in `worker/env.ts`: `DB: D1Database; IMAGES: R2Bucket; VOICE_LIMITER: RateLimit; OPENAI_API_KEY; ADMIN_PASSWORD; ADMIN_SESSION_SECRET; VOICE_MODEL; VOICE_NAME; SUMMARY_MODEL`.

- [ ] **Step 1:** `git init`. Scaffold with `npm create cloudflare@latest -- . --framework=react` (Vite + React + `@cloudflare/vite-plugin`, TS). Add deps: `hono zod zustand react-router @openai/agents`. Dev deps: `tailwindcss @tailwindcss/vite vitest@^4.1.0 @cloudflare/vitest-plugin @testing-library/react @testing-library/user-event jsdom`. Delete scaffold demo code you don't use.
- [ ] **Step 2:** `wrangler.jsonc`: `main: "./worker/index.ts"`, `compatibility_date` = today, `assets: { not_found_handling: "single-page-application", run_worker_first: ["/api/*"] }`, `d1_databases: [{binding:"DB", database_name:"callmind", database_id:"<local placeholder>"}]`, `r2_buckets: [{binding:"IMAGES", bucket_name:"callmind-images"}]` (**VERIFY** key shape on the R2 Workers-binding docs page), `ratelimits: [{name:"VOICE_LIMITER", namespace_id:"1001", simple:{limit:5, period:60}}]`, `vars` as in Global Constraints. `.gitignore`: `.wrangler`, `.dev.vars*` (but not `.dev.vars.example`), `.env*`, `node_modules`, `dist`.
- [ ] **Step 3:** `vitest.config.ts` with two projects: `worker` (plugin `cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })`, include `worker/**/*.test.ts`) and `web` (environment `jsdom`, include `src/**/*.test.{ts,tsx}`). **VERIFY** that Vitest 4 `test.projects` works with the cloudflare plugin; if not, use two config files and two npm scripts.
- [ ] **Step 4:** Failing test `worker/test/health.test.ts`: `GET /api/health` → 200 `{ ok: true }`; unknown `/api/x` → 404 `{ error: "NOT_FOUND" }`.
- [ ] **Step 5:** Implement `/api/health`, a JSON `notFound` and `onError` handler producing `ApiError`. `npx vitest run` → PASS.
- [ ] **Step 6:** Commit `chore: scaffold worker + spa`.

**Bạn kiểm tra:** `npm run dev` → mở `http://localhost:5173/` thấy trang React trống; mở `/api/health` thấy `{"ok":true}`. `npx vitest run` xanh.

### Task 1: Shared contracts + rules

**Files:** Create `shared/contracts.ts`, `shared/rules.ts`, `shared/rules.test.ts`, `shared/contracts.test.ts`

**Interfaces** (zod schemas + inferred types):
- `ProductSummary { id: number; slug: string; name: string; category: string; gender: 'men'|'women'|'unisex'; price: number; image: string; colors: {name: string; hex: string; image: string}[]; sizes: string[]; inStock: boolean }`
- `Variant { id: number; color: string; colorHex: string; size: string; sku: string; stock: number }`
- `ProductDetail = ProductSummary & { description: string; material: string; fit: string; occasions: string[]; images: {url: string; color: string|null}[]; variants: Variant[] }`
- `ProductQuery` (query strings coerced): `q?, category?, gender?, color?, size?, min_price?, max_price?, occasion?, sort?: 'newest'|'price_asc'|'price_desc', page?: int≥1 = 1, limit?: int 1..48 = 24`
- `OrderInput { customer: {name: string(2..80); phone: string(VN regex); address: string(10..300)}; note?: string(≤500); items: {variantId: number; qty: int 1..10}[] (1..20); channel: 'web'|'voice'; callId?: string(uuid) }` (unknown keys stripped)
- `OrderStatus = 'pending'|'confirmed'|'shipping'|'delivered'|'cancelled'`, `NEXT_STATUSES: Record<OrderStatus, OrderStatus[]>` per spec §7.4
- `Order { code; status; customer; note; items: {variantId; productName; color; size; unitPrice; qty}[]; subtotal; shippingFee; total; channel; callId: string|null; createdAt: string }`
- `TranscriptEntry { role: 'user'|'assistant'; text: string; at: number }`, `ToolLogEntry { name: string; args: unknown; result: unknown; ok: boolean; ms: number; at: number }`
- `CallEndInput { transcript: TranscriptEntry[] (≤500); toolLog: ToolLogEntry[] (≤300); orderCode?: string }`
- `ApiError { error: string; details?: unknown }`
- `shared/rules.ts`: `SHIPPING_FEE`, `FREE_SHIPPING_THRESHOLD`, `shippingFee(subtotal)`, `PHONE_RE`, `ORDER_CODE_RE`, `formatVnd(n)` (→ `"490.000₫"`), `normalizeVi(s)` (lowercase, strip diacritics, `đ`→`d`, collapse spaces).

- [ ] **Step 1:** Failing tests: `shippingFee(499_999) === 30_000`, `shippingFee(500_000) === 0`, `formatVnd(490000) === "490.000₫"`, `normalizeVi("Áo Sơ Mi  Đen") === "ao so mi den"`; `OrderInput` rejects phone `0123456789`, accepts `0912345678` and `+84912345678`, strips an extra `unitPrice` key; `ProductQuery` coerces `"500000"` → `500000` and rejects `limit=49`; `NEXT_STATUSES.delivered` is empty.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(shared): contracts and commerce rules`.

**Bạn kiểm tra:** đọc `shared/contracts.ts`: đây là "hợp đồng" giữa API, giao diện và voice, nên chỗ nào thấy lạ thì hỏi lại ngay ở bước này.

### Task 2: Catalog source: H&M picks + photos

**Files:** Create `seed/pick_catalog.py`, `seed/check_catalog.py`, `seed/catalog.json` (generated, committed), `public/products/*.webp` (generated, committed), npm scripts `seed:pick` = `uv run --no-project --with duckdb --with pillow python -I seed/pick_catalog.py`, `seed:check` = same for `check_catalog.py`

**Sources (verified 2026-12-01, spec §9.1):**
- Metadata parquet: `https://huggingface.co/datasets/dinhlnd1610/HM-Personalized-Fashion-Recommendations/resolve/main/articles/train-00000-of-00001.parquet` (7 MB; download to `.cache/`, gitignored). `article_id` is an integer here: zero-pad to 10 digits.
- Photos: `https://huggingface.co/datasets/Nonna123321/hm_images/resolve/main/images.zip`, size `30039644052` bytes. Never download it whole. Open it with Python `zipfile.ZipFile` over a small seekable file object whose `read(k)` does an HTTP `Range: bytes=p-(p+k-1)` request (clamp `k` to the file end; pass the known size; don't wrap in `BufferedReader`). Entry names: `images/<aid[:3]>/<aid>.jpg`. Listing ~105k entries takes ~7 s; each photo is ~100–700 KB.

**Selection rules (`pick_catalog.py`, deterministic, no randomness):**
- Category from `product_type_name`: `Shirt`→`ao-so-mi`, `T-shirt`→`ao-thun`, `Trousers`/`Shorts`→`quan`, `Dress`/`Skirt`→`vay-dam`, `Jacket`/`Blazer`/`Coat`→`ao-khoac`. Gender from `index_group_name`: `Menswear`→`men`, `Ladieswear`/`Divided`→`women`; skip others (kids, sport, baby).
- Only `graphical_appearance_name` in `Solid`, `Melange`, `Denim` (no prints/logos). One article per distinct `colour_group_name`; keep products with 2–4 such colors (take the first 4 by `article_id`).
- Targets (~45): `ao-so-mi` men 8 (≥4 that have White, and ≥1 of those also Black), women 3; `ao-thun` 8; `quan` 9; `vay-dam` 9; `ao-khoac` 8. Mix genders where the category allows. Prefer products whose every chosen article has an entry in the zip.
- Photos: resize to 800 px wide, save as WebP quality 80 → `public/products/<product_code>-<colour-slug>.webp` (`colour-slug` = lowercase `colour_group_name`, spaces → `-`).
- `catalog.json`: `{ productCode, category, gender, nameEn, productType, descEn, colors: { nameEn, image }[] }[]`, sorted by category then productCode.

- [ ] **Step 1:** Write `pick_catalog.py` per the rules; print a summary table (category × gender counts, total photos, total MB).
- [ ] **Step 2:** `check_catalog.py`: fails (exit 1) and lists every product with <2 colors, a missing/empty image file, an image narrower than 600 px, or an empty `descEn`. Run both scripts → check passes.
- [ ] **Step 3:** If any photo is missing or ugly, list it for the owner (they generate it with GPT Image 2 under the same file name), then re-run the check. If the zip mirror is gone, stop and report (fallback: Kaggle CLI per-file download with the owner's account).
- [ ] **Step 4:** Commit `feat(seed): H&M catalog picks and photos`.

**Bạn kiểm tra:** mở thư mục `public/products/` xem ảnh (cùng một mẫu phải có 2–4 màu). Đọc lướt `seed/catalog.json`. `npm run seed:check` báo sạch.

### Task 3: DB schema + test helper

**Files:** Create `migrations/0001_init.sql`, `worker/test/helpers/db.ts`, `worker/test/schema.test.ts`

**Interfaces:** Tables exactly as spec §7.6, plus `products.search_text TEXT NOT NULL`, `variants.stock INTEGER NOT NULL CHECK (stock >= 0)`, `orders.status` CHECK in the 5 statuses, `calls.id TEXT PRIMARY KEY` (uuid). Indexes on `products(category_id)`, `products(is_active)`, `variants(product_id)`, `orders(created_at)`, `calls(started_at)`. Test helper `resetDb(env, seedSql?)` applies migrations (and optional seed SQL). **VERIFY** the migration helper names (`readD1Migrations`/`applyD1Migrations`) against the "Tests using D1 with migrations" fixture linked from the Vitest recipes page.

- [ ] **Step 1:** Failing test: after `resetDb` with a tiny inline fixture (1 category, 1 product, 1 variant stock 1), `UPDATE variants SET stock = -1` throws; inserting a duplicate `sku` throws; an order with status `foo` throws.
- [ ] **Step 2:** Write the migration. `npx wrangler d1 migrations apply callmind --local`. Tests PASS. Commit `feat(db): schema`.

**Bạn kiểm tra:** đọc `migrations/0001_init.sql` (khoảng 60–80 dòng) và so với spec §7.6.

### Task 4: Seed: Vietnamese catalog → seed.sql

**Files:** Create `seed/products.vi.json` (hand-written content), `seed/build.ts` (`npm run seed:build` writes `seed/seed.sql`), `seed/seed.sql` (generated, committed), `worker/test/seed.test.ts`

**Rules:**
- `products.vi.json` keyed by `productCode`: `{ name, description (2–3 sentences, from descEn), material, fit, occasions[] }`. Occasions from `["di-lam","di-choi","du-tiec","the-thao","o-nha"]`. Natural Vietnamese shop copy, e.g. "Áo sơ mi Oxford cổ button-down".
- `build.ts` joins `catalog.json` + `products.vi.json`. (Task 4e extends this to the 10 categories of spec §7.9.) 5 categories (`ao-so-mi` "Áo sơ mi", `ao-thun` "Áo thun", `quan` "Quần", `vay-dam` "Váy & đầm", `ao-khoac` "Áo khoác").
- Color names: map `nameEn` → Vietnamese + hex in one table in `build.ts` (`White`→`trắng #FFFFFF`, `Black`→`đen #111111`, `Dark Blue`→`xanh navy #1F2A44`, `Light Blue`→`xanh nhạt #A9C7E8`, `Beige`→`be #D9C8A9`, `Greenish Khaki`→`xanh rêu #6B6B47`, …; fail the build on an unmapped color).
- Price per product from a fixed band per category, whole thousands, deterministic from `productCode` (`ao-thun` 149k–299k, `ao-so-mi` 299k–549k, `quan` 299k–699k, `vay-dam` 349k–899k, `ao-khoac` 599k–1.2M). The ≥4 white men's shirts must be under 500k.
- Sizes `S M L XL` (`quan` `29 30 31 32 34`). Stock 0–20, deterministic; ensure ≥5 variants with stock 0 and ≥5 with stock 1. SKU `<productCode>-<colour-slug>-<size>`.
- One `product_images` row per color (`url = /products/<file>.webp`, `color` = Vietnamese name). `slug` from `normalizeVi(name)` + short code suffix. `search_text = normalizeVi(name + category name + colors)`.

- [ ] **Step 1:** Failing test `seed.test.ts` (`resetDb` with `seed.sql`): ≥40 active products; every product has ≥2 colors, ≥1 variant per color, 1 image per color; ≥4 products in `ao-so-mi`, gender men, color `trắng`, price < 500000, one of them also `đen`; ≥5 variants stock 0.
- [ ] **Step 2:** Write `products.vi.json` and `build.ts`; `npm run seed:build`; apply locally (`npx wrangler d1 execute callmind --local --file=seed/seed.sql`). Tests PASS. Commit `feat(seed): vietnamese catalog`.

**Bạn kiểm tra:** đọc lướt `seed/products.vi.json` xem tên và mô tả tiếng Việt có tự nhiên không. Có thể chạy `npx wrangler d1 execute callmind --local --command "select name, price from products limit 10"`.

### Task 4b: Catalog enrichment: English, tags, roles, outfit pairs

**Files:** Create `migrations/0002_enrich.sql`; Modify `seed/products.vi.json`, `seed/build.ts`, `seed/seed.sql` (generated), `shared/contracts.ts` (commit message says so), `shared/rules.ts`, `worker/test/seed.test.ts`

**Rules (spec §7.6–7.8):**
- Migration 0002 adds `categories.name_en`, `products.{name_en, description_en, material_en, fit_en, seasons, role, formality, pattern, tags}`, `variants.color_en`, table `outfit_pairs`. CHECKs on `role`, `formality` (1–3), `pattern`.
- `products.vi.json` gains per product: `nameEn` (clean shop English, not the raw H&M name), `descriptionEn`, `materialEn`, `fitEn`, `seasons`, `role`, `formality`, `pattern`, `tags: {vi, en}` (3–6 each). Infer from `catalog.json` plus the H&M fields `product_type_name`, `graphical_appearance_name`, `section_name`, `detail_desc` (re-read with DuckDB if `catalog.json` lacks them; extend `pick_catalog.py` output only if needed) and the photos. Never claim what the source does not support.
- Colour table in `build.ts` gains the English name. `NEUTRAL_COLORS` + `isNeutral(name)` in `shared/rules.ts` (normalized prefix match, both languages).
- `search_text` = normalized names, descriptions, materials, category names, colors and tags in both languages.
- `build.ts` fills `outfit_pairs` with the spec §7.8 part-1 static filters and `rule_score` (`cobuy_lift` NULL until Task 4c). Put the rule code in `shared/outfit.ts` so the admin API (Task 19) and the outfit API (Task 6b) reuse it. Also put the color-harmony function there (`colorHarmony(hexA, hexB) → {score, kind}`, spec §7.8 part 2) with unit tests: white+red = neutral best, light blue + navy = tone-on-tone, beige + brown = analogous, red + green = complementary lower, red + purple = penalized.
- Contracts: `ProductQuery` gains `season?` and `lang?: 'vi'|'en'`; `ProductDetail` gains `seasons`, `formality`, `pattern`.

- [ ] **Step 1:** Failing tests: every product has `name_en`, ≥1 season, a valid role, ≥3 tags per language; ≥3 products with `mua-dong`, all in `ao-khoac`; `search_text` of a winter coat contains `giu am` and `warm`; every top has ≥1 rule pair with a bottom of the same gender; no pair joins two patterned items; `isNeutral("xanh navy")` true, `isNeutral("đỏ đô")` false.
- [ ] **Step 2:** Implement; `npm run seed:build`; reset the local D1 and re-apply both migrations and the seed. Tests PASS. Commit `feat(seed): english content, tags and outfit pairs`.

**Bạn kiểm tra:** đọc `seed/products.vi.json`: tên tiếng Anh, `seasons` và `tags` của vài sản phẩm, đặc biệt nhóm áo khoác (mùa đông) và váy (mùa hè). Sai chỗ nào thì sửa thẳng trong file JSON rồi chạy `npm run seed:build`.

### Task 4d: Catalog 300: re-pick + photos

**Files:** Modify `seed/pick_catalog.py`, `seed/check_catalog.py`, `seed/catalog.json` (generated), `public/products/*.webp` (generated; old files no longer picked are deleted)

**Rules (spec §7.9):**
- Category quotas, H&M product types and gender balance exactly as the §7.9 table; total 300. Keep the current filters (Solid/Melange/Denim, no Other/Unknown/Transparent colour, no Mama section) and determinism. ≥ 2 colors per product, keep at most 3 (prefer distinct colour groups, white/black first when present). Keep the 45 current products where they fit their quota, so existing content stays valid.
- `catalog.json` entries gain `productTypeName`, `sectionName`, `graphicalAppearance` (the content writers need them).
- Photos as before (range reads from the zip, WebP 800 px q80). Report total photos, MB and run time.
- `check_catalog.py`: quotas met, ≥ 8 men's formal trousers/chinos in `quan` (product type Trousers, names/descriptions with chino/suit/tailored/formal), ≥ 4 men's white shirts, every image file exists.

- [ ] **Step 1:** Extend the check first, run it against the old catalog, and watch it fail on quotas.
- [ ] **Step 2:** Implement, `npm run seed:pick`, `npm run seed:check` (0 errors). Record counts/MB/time in `docs/cv-metrics.md`. Commit `feat(seed): 300-product catalog`.

**Bạn kiểm tra:** mở thư mục `public/products/`, lướt ảnh (chế độ xem thumbnail), xem có ảnh lỗi hay lạc loại không. Xem bảng số lượng theo danh mục trong report.

### Task 4e: Content for 300 products (3 parallel agents) + merge

**Files:** Create `seed/content/part-1.json`, `part-2.json`, `part-3.json` (one per agent, 100 products each, split by the controller by sorted `productCode`); Modify `seed/build.ts` (reads all parts plus the existing `products.vi.json` entries, fails on a missing or duplicate `productCode`), `seed/seed.sql` (generated), `worker/test/seed.test.ts`

**Rules:**
- The 3 writer agents run in parallel. Each touches only its own part file and reads `seed/catalog.json`, the photos and the existing `products.vi.json` as a style guide. Schema per product is the same as the Task 4b entries: name, description, material, fit, occasions, nameEn, descriptionEn, materialEn, fitEn, seasons, role, formality, pattern, tags {vi, en}.
- Existing 45 entries are kept; writers skip them.
- Same content rules as Tasks 4 and 4b: natural shop copy, no raw H&M names, no claims the source does not support, "nam"/"nữ" in names where natural, colour table entries for any new colour (the controller merges colour additions into `build.ts`, so writers list them in their report instead of editing `build.ts`).
- After the writers finish, one integration step (the controller or one agent): merge colours, extend `build.ts` for the 10 categories and price bands of §7.9, role `other`, rerun seed, and update tests (≥ 290 active products, per-category counts, demo guarantees, ≥ 20 winter items across `ao-khoac`/`ao-len`, `other` never in `outfit_pairs`).
- Review: one reviewer reads a random sample of 30 entries (10 per part) plus the merge diff.

- [ ] **Step 1:** Writers produce the 3 parts in parallel.
- [ ] **Step 2:** Integrate, `npm run seed:build`, tests PASS, reset local D1. Record counts in `docs/cv-metrics.md`. Commit `feat(seed): content for 300 products`.

**Bạn kiểm tra:** mở ngẫu nhiên 10 sản phẩm trong mỗi file `seed/content/part-*.json`, đọc tên và mô tả tiếng Việt và tiếng Anh.

### Task 4c: Co-purchase pairs from H&M transactions

**Files:** Create `seed/cobuy.py` (`npm run seed:cobuy`, `uv run --no-project --with duckdb python -I`), `seed/cobuy.json` (generated, committed); Modify `seed/build.ts` (loads `cobuy.json` into `outfit_pairs.cobuy_lift`), `worker/test/seed.test.ts`, `package.json`

**Rules (spec §7.8 part 3):**
- Read the 7 `transactions/train-0000k-of-00007.parquet` files of the §9.1 metadata mirror with DuckDB. Download them into the gitignored `.cache/hm/` (≈ 0.9 GB, untrusted data: own directory, Python `-I`, paths as arguments) or query over HTTP if DuckDB range reads prove fast enough; report which and the time.
- Keep only rows whose `article_id` belongs to our catalog (articles from `catalog.json` color images → map to `productCode`). Pairs = same `customer_id`, same `t_dat`, different products, cross-role (roles from `products.vi.json`). Lift at product level. Winter-season products (`seasons` has `mua-dong`) count only Nov–Feb transactions.
- First print a coverage table (transactions per product, pairs per product) and choose the minimum support N from it; write N and the reason into the report. Pairs under N are dropped.
- `cobuy.json`: `{ generatedAt, transactionsScanned, minSupport, pairs: [{a, b, count, lift}] }`, sorted, deterministic.

- [ ] **Step 1:** Failing test: after seeding, `outfit_pairs` has ≥1 row with non-null `cobuy_lift`, every such pair is cross-role and same gender, `lift > 0`.
- [ ] **Step 2:** Implement; run `npm run seed:cobuy` then `npm run seed:build`. Tests PASS. Record in `docs/cv-metrics.md`: transactions scanned, scan time, products with ≥1 co-purchase partner (count and %), N. Commit `feat(seed): co-purchase pairs from H&M transactions`.

**Bạn kiểm tra:** đọc bảng coverage trong report (mỗi sản phẩm có bao nhiêu lượt mua và bao nhiêu cặp mua cùng), rồi lướt `seed/cobuy.json` xem vài cặp có lift cao nhất có hợp lý không (ví dụ áo sơ mi với quần tây).

### Task 5: Catalog API: product list + filters

**Files:** Modify `worker/routes/catalog.ts`; Create `worker/db/catalog.ts`, `worker/test/catalog.list.test.ts`

**Interfaces:** `GET /api/products` → `{ items: ProductSummary[]; total: number }` (query = `ProductQuery`). `ProductSummary.image` = first color's image; `colors[].image` lets the UI swap photos.

- [ ] **Step 1:** Failing tests: `filters category+gender+color+max_price` (`?category=ao-so-mi&gender=men&color=trắng&max_price=500000` → every item price ≤ 500000 and colors include "trắng"); `q matches name accent-insensitively` (`q=so mi` finds "Áo sơ mi"); `size filter only returns products with that size in stock`; `sort=price_asc is ascending`; `page/limit/total consistent`; `limit=49 → 400 VALIDATION`; `inactive products hidden`.
Also: `season=mua-dong` returns only products whose `seasons` contains it; `lang=en` returns English names/colors (tests `season filter`, `lang=en returns English names`, `q=warm jacket matches via English tags`).
- [ ] **Step 2:** Implement. Search: `search_text LIKE ?` per `normalizeVi(q)` word, ANDed. Color filter compares `normalizeVi` on both sides. Parameterized SQL only; at most a few D1 queries per request (spec §5 limits).
- [ ] **Step 3:** Tests PASS. Commit `feat(api): product list and filters`.

**Bạn kiểm tra:** `npm run dev`, mở `/api/products?category=ao-so-mi&color=trắng&max_price=500000` và `/api/products?q=so mi`.

### Task 6: Catalog API: detail, by-id, categories

**Files:** Modify `worker/routes/catalog.ts`, `worker/db/catalog.ts`; Create `worker/test/catalog.detail.test.ts`

**Interfaces:** `GET /api/categories?lang=` → `{slug,name}[]` sorted; `GET /api/products/:slug` → `ProductDetail` | 404 `NOT_FOUND`; `GET /api/products/by-id/:id` → `ProductDetail` | 404 (voice tools use ids). `GET /api/images/:key` streams from R2 with `Cache-Control: public, max-age=31536000, immutable`, 404 if missing (used by admin uploads, Task 19).

Detail also returns `seasons`, `formality`, `pattern` and honours `lang`.

- [ ] **Step 1:** Failing tests: `detail lang=en returns English description and colors`; `detail has variants with stock and one image per color`; `by-id equals by-slug`; `unknown slug → 404 NOT_FOUND`; `inactive product → 404`; `categories sorted`; `image key missing → 404`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(api): product detail and categories`.

**Bạn kiểm tra:** mở `/api/categories` và `/api/products/<một slug lấy từ danh sách>`.

### Task 6b: Outfit API

**Files:** Modify `worker/routes/catalog.ts`, `worker/db/catalog.ts`, `shared/contracts.ts` (adds `Outfit`, commit message says so); Create `worker/db/outfit.ts`, `worker/test/outfit.test.ts`

**Interfaces:** `GET /api/products/:id/outfit?color=&occasion=&lang=` → `Outfit = { base: ProductSummary; items: { product: ProductSummary; color: string; reason: string }[] }` (≤3), 404 for unknown/inactive id. Algorithm exactly as spec §7.8 parts 1–4: read `outfit_pairs` for the product, drop out-of-stock partners, color harmony per partner color (from `shared/outfit.ts`, best in-stock color wins), blend `0.4·rule + 0.3·color + 0.3·cobuy_norm` (NULL cobuy re-spreads weight), `occasion` boosts/filters, greedy MMR on role+color family. `reason` localized, from the strongest component.

- [ ] **Step 1:** Failing tests: `top gets a bottom of same gender`; `out-of-stock partner excluded`; `red base prefers a neutral partner color`; `never two patterned items`; `higher cobuy_lift ranks first when rule and color tie`; `MMR does not return two items of the same role+color family`; `occasion=du-tiec only returns partners with that occasion`; `lang=en reason is English`; `unknown id → 404`.
- [ ] **Step 2:** Implement (≤3 D1 queries). Tests PASS. Commit `feat(api): outfit suggestions`.

**Bạn kiểm tra:** mở `/api/products/<id áo sơ mi trắng>/outfit` và `...?lang=en`, xem gợi ý và câu lý do có hợp lý không.

### Task 7: Orders API: create with atomic stock

**Files:** Modify `worker/routes/orders.ts`; Create `worker/db/orders.ts`, `worker/lib/orderCode.ts`, `worker/test/orders.create.test.ts`

**Interfaces:** `POST /api/orders` (`OrderInput`) → 201 `{ code: string; total: number }`, 400 `VALIDATION`, 409 `{ error: "OUT_OF_STOCK", details: { variantId, available } }`. `createOrder(env, input)` exported for reuse.

- [ ] **Step 1:** Failing tests: `creates order and decrements stock`; `ignores client-sent prices` (extra `unitPrice: 1` → stored unit_price = DB price); `shipping fee 30000 under 500k, 0 at 500k`; `out of stock → 409 with variantId and stock unchanged`; `concurrent orders on last unit: one succeeds` (`Promise.all` two orders for a stock-1 variant → statuses sorted `[201, 409]`, final stock 0); `invalid phone → 400`; `voice order stores channel and callId`; `code matches ORDER_CODE_RE`.
- [ ] **Step 2:** Implement: read variants + prices, pre-check stock for a friendly 409, then one `env.DB.batch([...])` with insert order, insert items, and `UPDATE variants SET stock = stock - ? WHERE id = ?` per line. The `CHECK` constraint makes a race fail the whole batch; map that error to 409. Order code: 6 chars from the spec alphabet via `crypto.getRandomValues`; retry on UNIQUE conflict up to 3 times.
- [ ] **Step 3:** Tests PASS. Commit `feat(api): create order with atomic stock`.

**Bạn kiểm tra:** chú ý nhất test `concurrent orders on last unit`, vì nó chứng minh không bán vượt số hàng còn.

### Task 8: Orders API: lookup + restock helper

**Files:** Modify `worker/routes/orders.ts`, `worker/db/orders.ts`; Create `worker/test/orders.lookup.test.ts`

**Interfaces:** `GET /api/orders/:code?phone=` → `Order` (404 if code unknown or phone mismatch; same body, so existence doesn't leak). `getOrder(env, code): Promise<Order|null>` and `restockOrder(env, orderId)` (adds item qtys back, one batch) exported for Task 20.

- [ ] **Step 1:** Failing tests: `lookup with right phone returns order with items and totals`; `wrong phone → 404`; `unknown code → 404 same body`; `restockOrder restores stock`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(api): order lookup and restock`.

**Bạn kiểm tra:** `npx vitest run` xanh toàn bộ. Đến đây toàn bộ API của shop đã xong.

### Task 9: Design tokens + base controls

**Files:** Create `docs/design-system.md`, `src/design/tokens.css`, `src/design/components/{Button,Input,Select,Badge,Field}.tsx`, `src/design/cx.ts`, `src/design/index.ts`, `src/design/components/base.test.tsx`; Modify `index.html` (Google Fonts link), `src/index.css` (import tokens)

*Revised 2026-12-02 (owner decision, spec §7.10): the palette is the one lilac-mist background plus ink, Klein blue for the stylist, brand dyes and number-tag pairs, and the motion tokens for the stage; Archivo is loaded as a variable font (`wdth 62..125`, `wght 100..900`).*

- [ ] **Step 1:** Load `ui-ux-pro-max` (read `references/quick-reference.md`, grep `data/products.csv` for fashion/e-commerce, `colors.csv`, `typography.csv`) and `frontend-design`. Write `docs/design-system.md`: chosen style (clean fashion retail; the photos are white-background studio shots, so the UI must frame them well), palette tokens (light only is fine for the demo), Vietnamese-capable font pairing (full diacritics), spacing, radius, motion durations, reduced-motion rule.
- [ ] **Step 2:** Failing tests: `Button has visible focus ring class and disabled state`; `Input shows error text linked by aria-describedby`; `Select is labelled`.
- [ ] **Step 3:** Implement tokens (Tailwind theme) and the 4 components. Tests PASS. Commit `feat(ui): design tokens and base controls`.

**Bạn kiểm tra:** đọc `docs/design-system.md` (khoảng 1 trang) và góp ý về màu và font ngay lúc này. Đổi ở bước này rẻ, đổi về sau thì đắt hơn.

### Task 10: Commerce components

**Files:** Create `src/design/components/{Price,NumberTag,ColorChips,SizeStock,ProductCard}.tsx`, `src/design/components/commerce.test.tsx`; Modify `src/design/index.ts` (exports)

**Interfaces** (spec §7.10, `docs/design-system.md` "Sợi chỉ"; tokens already exist from Task 9):
- `Price({ value: number; size?: 'md'|'lg' })` → `formatVnd`, Archivo 75% width, weight 800.
- `NumberTag({ n: number; size?: 'md'|'sm' })` → the card's position badge; colours from `TAG_COLORS[(n-1) % 3]` exported from the same file (coral + ink text, cobalt + white, saffron + ink; all AA, see design-system).
- `ColorChips({ colors: {name: string; hex: string}[]; value: string; onPick(name) })` → round swatch + name, `aria-pressed` on the current one, 44px tall.
- `SizeStock({ sizes: {size: string; stock: number}[]; value?: string; asked?: string; onPick(size) })` → stock 0 = disabled, "hết", struck; stock 1 = "chỉ còn 1" in warning colour; others "còn N"; `asked` gets the accent ring (the stylist pointed at it).
- `ProductCard({ product: ProductSummary; position: number; image?: string; highlighted?: boolean; reason?: string; badge?: string; compact?: boolean; onPick?: () => void })` → a `<button>`: white-bordered print (`print-frame` utility, slight tilt by position, untinted photo, `loading="lazy"`, width/height set), `NumberTag`, name (2 lines), `Price`, optional `reason` bubble (accent text) and `badge` ("Stylist gợi ý"). `aria-label` = "Mẫu N: name, price"; `aria-current="true"` when highlighted (outline in the tag colour). When `image` changes the photo crossfades (opacity only). `compact` = thumbnail for the contact strip (no name/price).

- [ ] **Step 1:** Failing tests: `SizeStock disables stock 0 and labels stock 1 as low`; `SizeStock rings the asked size`; `ProductCard renders price via formatVnd, the number tag and aria-current when highlighted`; `ProductCard image prop switches img src`; `ColorChips has an accessible name and aria-pressed per colour`; `NumberTag uses ink text on coral and saffron, white on cobalt`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(ui): commerce components`.

**Bạn kiểm tra:** test xanh. Phần nhìn bằng mắt sẽ xem ở `/styleguide` trong Task 11.

### Task 11: Stage motion + /styleguide

**Owner decision 2026-12-02:** animation uses the Motion library (`motion`, `motion/react`: `AnimatePresence`, `layout`, `pathLength`, `useReducedMotion`) instead of hand-written Web Animations API helpers. The durations and behaviour below still apply; later tasks (15, 28, 29) use the same Motion presets.

**Files:** Create `src/stage/motion.ts` (Motion variants/transition presets + `prefersReducedMotion`), `src/stage/Stage.tsx`, `src/stage/anchor.ts`, `src/stage/motion.test.tsx`, `src/routes/styleguide.tsx`; Modify `src/App.tsx` (route `/styleguide`), `package.json` (`motion`)

**Interfaces** (transform/opacity only):
- `prefersReducedMotion(): boolean` → `matchMedia('(prefers-reduced-motion: reduce)')` or URL `?motion=reduce`.
- `useOrbAnchor` (Zustand) `{ x: number; y: number; set(x, y) }` → where things come out of / go back into. Default: bottom centre of the viewport; the Orb sets it from Task 28.
- `appear(els: HTMLElement[], opts?: { stagger?: number /*150*/; colors?: string[]; threads?: SVGSVGElement | null })` → each element flies out of the anchor in a 3D arc (900 ms, `--duration-materialise`), lands with its tilt; draws a thread in `colors[i]` when `threads` is given.
- `vanish(els): Promise<void>` → back into the anchor (480 ms ease-in), resolves when all finished.
- `flip(els, mutate)` → FLIP between two layouts (560 ms). `zoomFrom(rect, el)` → grow an element from another element's rect (680 ms).
- `drawThread(svg, toEl, color, delay?)` → quadratic path from the anchor, dash-draw 520 ms, fade 460 ms, then removed.
- Reduced motion: every helper uses a 200 ms opacity fade only and draws no thread.

- [ ] **Step 1:** Failing tests: `reduced motion uses opacity-only keyframes and draws no thread`; `appear staggers delays by index`; `vanish resolves after its animations finish`; `drawThread removes the path after it fades`.
- [ ] **Step 2:** Implement. `/styleguide` (on the lilac-mist background) shows every Task 9–10 component in every state, three real seed photos as `ProductCard`s (one highlighted, one with a reason and badge, one compact), a "Phát lại hiệu ứng" button that replays `appear`/`vanish`/`flip`, and a static SVG stand-in for the orb.
- [ ] **Step 3:** Tests PASS. Screenshot `/styleguide` at 375 px and 1280 px; self-review against ui-ux-pro-max priority 1–3 rules (accessibility, touch targets, contrast). Commit `feat(ui): stage motion and styleguide`.

**Bạn kiểm tra:** mở `http://localhost:5173/styleguide`, bấm "Phát lại hiệu ứng" xem thẻ bay ra và bay về; mở `/styleguide?motion=reduce` thấy chỉ mờ dần. Đây là lần đầu bạn thấy "gu" giao diện trong app thật.

### Task 11b: i18n: dictionary, useT, language toggle

**Files:** Create `src/i18n/{vi,en,index}.ts`, `src/i18n/LangToggle.tsx`, `src/i18n/i18n.test.tsx`; Modify `src/routes/styleguide.tsx` (strings through `t()`, toggle shown)

**Interfaces:** `useLang()` (Zustand, `localStorage` key `cm_lang`, default `vi`, try/catch) → `{ lang: 'vi'|'en'; setLang }`; sets `document.documentElement.lang`. `useT()` → `t(key, vars?)`; `en.ts` is typed `Record<keyof typeof vi, string>` so a missing key fails `tsc`. `LangToggle` = small VI/EN segmented control.

- [ ] **Step 1:** Failing tests: `toggle switches text and html lang`; `choice survives reload and storage throwing`; `t interpolates {vars}`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(ui): i18n dictionary and language toggle`.

**Bạn kiểm tra:** mở `/styleguide`, bấm VI/EN thấy chữ đổi theo.

### Task 12: Client API + cart store + stage store

**Files:** Create `src/lib/api.ts`, `src/cart/store.ts`, `src/shop/stage/store.ts`, `src/shop/stage/actions.ts`, `src/cart/store.test.ts`, `src/shop/stage/stage.test.ts`; Modify `src/i18n/{vi,en,index}.ts` (set-word keys; export the non-hook `translate(key, vars)` behind `useT` if 11b did not)

**Interfaces (Tasks 13–17 and 25–29b drive these, keep exact names):**
- `api`: `listProducts(q: ProductQuery)`, `getProduct(slug)`, `getProductById(id)`, `listCategories()`, `getOutfit(id, color?, occasion?)`, `createOrder(input: OrderInput)`, `getOrder(code, phone)`; throws `ApiRequestError { status; error; details }`. Every catalog call adds the current `useLang().lang`.
- `useCart` (Zustand, persisted to `localStorage` key `cm_cart`, try/catch): `lines: CartLine[]` where `CartLine { variantId; productId; slug; name; color; colorHex; size; unitPrice; qty; image }` (`colorHex` from the variant, used by the orb palette in Task 28); `add(line)`, `setQty(variantId, qty)` (0 removes), `clear()`, `subtotal()`, `open: boolean` (bag sheet), `setOpen(b)`, `lastAddedAt: number`, `lastAdded: CartLine | null` (drives the fly-into-bag animation for every add path, Task 15).
- `useStage` (Zustand): `view: 'welcome'|'results'|'focus'|'outfit'|'checkout'|'success'|'lookup'`; `results: { items: ProductSummary[] /*≤6*/; page: 0|1 /*positions 1–3 or 4–6; never more than 3 cards on screen*/; images: Record<number, string> /*matched-colour image per product id*/ } | null`; `highlighted: number|null` (1-based position of the cards on screen: results, or outfit partners in the outfit view); `focus: { product: ProductDetail; color: string; askedSize?: string } | null`; `outfit: Outfit | null`; `checkoutCard: { open: boolean; name: string; phone: string; address: string; readBack: string[] /*from prepare_checkout, Task 26*/; reading: 'items'|'total'|'name'|'phone'|'address'|'confirm'|'all'|null /*'all' = whole card, Task 29 fallback*/ }`; `order: Order | null`; `word: string` (the giant set word); `bloomAt: number`; `callLive: boolean` (set by the session in Task 27; views use it to leave follow-ups such as the outfit to the stylist).
- `actions` (one module used by taps, the typed search, voice tools and the replay; plain functions over the stores, no React): `showResults(items, { color?, word })` (keeps ≤6, shows page 0, picks `colors.find(normalizeVi(name) === normalizeVi(color))?.image ?? image`), `showMore(): boolean` (page 0 → 1, cards 4–6 replace 1–3; false when there are none), `highlight(n): boolean` (out of range → false, state unchanged), `focusProduct(detail, color?, askedSize?)`, `setColor(name): string[] | true` (unknown → the available names), `showOutfit(outfit, occasion?)`, `openCheckout(partial)`, `updateCheckout(partial)`, `setReading(section|null)`, `showOrder(order, 'success'|'lookup')`, `resetStage()`.
- Set word (the giant decorative word, spec §7.10), set inside the actions through `translate`: results → the `word` passed in (the typed text, or the tool's `query`, else category name + colour; cut to 24 characters); `focusProduct` → "Size {size}?" when `askedSize`, else the colour; `setColor` → "Màu {colour}"; `showOutfit` → the occasion label ("Đi làm") or "Phối đồ"; checkout → "Đặt hàng"; success → "Cảm ơn!"; lookup → "Đơn {code}"; welcome → empty. Keys `word.size`, `word.color`, `word.outfit`, `word.checkout`, `word.success`, `word.lookup` in both dictionaries.

- [ ] **Step 1:** Failing tests: `cart add same variant merges qty (max 10)`; `cart survives reload via localStorage and survives storage throwing`; `subtotal sums lines`; `api throws ApiRequestError with server error code` (mock fetch); `showResults keeps 6, shows 3 and uses the image of the matched colour`; `showMore replaces 1–3 with 4–6 once and then returns false`; `highlight out of range returns false and keeps state`; `setColor with an unknown colour returns the available names`; `actions set the set word for each view`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(shop): client api and stage stores`.

**Bạn kiểm tra:** chỉ cần test xanh. Task này chưa có gì để nhìn.

### Task 13: Stage shell + welcome

**Files:** Create `src/shop/layout/{StageShell,TopBar,Dock,BagSheet,TypeLine,SuggestionChip,Announcer,SetWord}.tsx`, `src/shop/views/Welcome.tsx`, `src/shop/layout/layout.test.tsx`; Modify `src/shop/routes.tsx` (`/` and `/order/:code` → `StageShell`)

**Interfaces:**
- `StageShell`: one lilac-mist background for the whole visit (never changes, spec §7.10); `TopBar` (wordmark, `LangToggle`, bag pill = count tag + subtotal, opens `BagSheet`); the stage area renders the view for `useStage.view` (placeholders for views built in Tasks 15–17); `SetWord` (giant `useStage.word`, mist-word colour, `aria-hidden`, fades on change); `Dock` at the bottom; an SVG layer for threads (passed to `appear`). **No tool panel anywhere in the shop.**
- `Dock`: dock orb slot (`#dock-slot`, a static SVG ball until Task 28), subtitles area (`aria-hidden`; filled in Task 28), `SuggestionChip({ text; onPick })` (hidden when `text` is empty), `TypeLine({ onSubmit(text) })` (keyboard button → input + "Gửi"; `T` opens it unless focus is already in an input), End button slot.
- Focus and keys: `BagSheet` is a modal sheet (focus moves into it, Tab is trapped, Esc or the close button closes it and returns focus to the bag pill). `TypeLine` is non-modal: Esc closes it and returns focus to its button; the input is focused when it opens.
- `Announcer`: polite live region; `announce(text)` appends a paragraph and keeps the last 6.
- Until voice exists, `TypeLine.onSubmit` runs the typed search: `api.listProducts({ q: text })` → `actions.showResults(items, { word: text })` (the same path is the "voice paused" fallback, spec §7.5).
- `Welcome`: the big orb slot (`#home-slot`, a static SVG ball until Task 28; the orb flies between this slot and the dock slot), headline "Bạn muốn mặc gì hôm nay?" (Archivo 62% width, 800), one-line lede with an example sentence, buttons "Bắt đầu nói" and "Xem demo tự chạy" (both hidden until Tasks 28 and 29b wire them).

- [ ] **Step 1:** Failing tests: `bag pill shows count and subtotal and opens the bag sheet`; `bag sheet traps focus and Esc closes it and returns focus to the bag pill`; `typed line opens on T, ignores T while typing, Esc closes it`; `typed line submits the text and calls listProducts with q` (mock api); `announcer appends polite messages and keeps 6`; `set word is aria-hidden and shows useStage.word`; `no tool panel is rendered in the shop`.
- [ ] **Step 2:** Implement. Mobile first (375 px: dock = orb 68 px + subtitles + stacked buttons). Tests PASS. Commit `feat(shop): stage shell and welcome`.

**Bạn kiểm tra:** mở `/`, thấy nền tím nhạt, tiêu đề lớn, nút Gõ ở góc dưới; bấm giỏ hàng thì mở túi (còn trống).

### Task 14: Listing + search page — dropped

Dropped by owner decision 2026-12-02 (spec §7.10): the voice-first stage has no listing page; the results view is in Task 15.

### Task 15: Results + focus views

**Files:** Create `src/shop/views/{Results,Focus}.tsx`, `src/shop/views/results.test.tsx`; Modify `src/shop/layout/StageShell.tsx` (mount the views)

**Behaviour:**
- `Results`: the 3 cards of `useStage.results.page` (positions 1–3 or 4–6) as `ProductCard` (image = `results.images[id]`), coming out of the orb with `appear` + threads in the tag colours; a line "Còn N mẫu nữa. Nói “xem thêm”" when page 0 has more. Every view change (in this and later view tasks, whoever triggers it: tap, typed search, voice or replay) first calls `vanish` on the leaving view's cards, then `appear` on the new ones; this is the only place the choreography is built.
- Tap = action (voice bridge comes in Task 26): tapping card N → `actions.highlight(n)` → `api.getProductById` → `actions.focusProduct(detail, current colour)`.
- `Focus`: the three cards shrink to a numbered contact strip (`flip`, `compact` cards), the focused photo grows from its card (`zoomFrom`); name, `Price`, material + fit, `ColorChips` (tap → `actions.setColor`, photo crossfades), `SizeStock` from the variants of the current colour (`asked` ring from `focus.askedSize`), "Thêm vào túi" button (needs a size; adds the exact variant, with `colorHex`, to `useCart`).
- Fly into the bag: a `TopBar` effect on `useCart.lastAddedAt` flies `lastAdded.image` from the focus photo (or from the orb anchor when no focus photo is on screen) into the bag pill and bumps it, so the voice `add_to_cart` (Task 25) and the replay get the same animation as the tap. Reduced motion: no flight, the count tag just updates.

- [ ] **Step 1:** Failing tests: `typed search shows at most 3 cards with number tags and a "more" line`; `cards show the image of the colour the search asked for`; `tapping card 2 focuses it and shows sizes with stock from the API`; `leaving the results view vanishes its cards before the focus view appears`; `colour chip swaps the photo to that colour's image`; `size with stock 0 cannot be picked`; `add to bag adds the right variant with its colorHex`; `any cart add (even from outside the view) flies into the bag and bumps it`; `reduced motion renders no thread paths`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(shop): results and focus views`.

**Bạn kiểm tra:** gõ "so mi trang" ở ô Gõ → 3 thẻ bay ra; chạm thẻ 2, đổi màu đen, chọn size L, bấm "Thêm vào túi" → ảnh bay vào túi.

### Task 15b: Search ranking: BM25 (FTS5) + Jev rerank, stage paging by 3

Spec §7.11. Owner decision 2026-12-02 after "sơ mi trắng" / "quần jean" returned unrelated products.

**Files:** Create `migrations/0003_search_fts.sql`, `worker/lib/rerank.ts`, `worker/test/catalog.rank.test.ts`, `worker/test/rerank.test.ts`; Modify `seed/build.ts` (fill `title`/FTS rows), `worker/db/catalog.ts`, `worker/env.ts`, `wrangler.jsonc` (`vars`), `.dev.vars.example`, `src/shop/stage/{store,actions}.ts` + `stage.test.ts`, `src/shop/views/Results.tsx` (+ test if the "more" line changes)

**Interfaces:**
- `products_fts` (FTS5, columns `title`, `body`, rowid = `products.id`), filled by the seed; `title` = `normalizeVi(name + name_en + category vi/en)`, `body` = `search_text`. **VERIFY** FTS5 + `bm25()` on local D1 first (a 3-line spike), before writing the rest.
- `listProducts` with `q`: SQL = filters + `products_fts MATCH ?` (OR-ed accent-stripped words, quoted so user text cannot inject FTS syntax) `ORDER BY bm25(products_fts, 10, 1) LIMIT 30`, then `rerank(env, q, candidates)`; `total` = items kept. Without `q`: unchanged.
- `rerank(env, query, candidates) → { items, path: 'jev'|'bm25' }` in `worker/lib/rerank.ts`: one OpenRouter Decisions request (`POST https://openrouter.ai/api/alpha/decisions`, model `env.JEV_MODEL`) with one yes/no question per candidate over its text **and one photo** (the matched colour's image, else the first; when `JEV_IMAGES="1"`). Photo as the public absolute URL in prod; when the request origin is localhost, read the file through the static assets and send a base64 data URL. Keep `p ≥ Number(env.JEV_MIN_SCORE)`, sort by `p` desc. Request/response JSON shape, including how an image part is passed, is **VERIFY** (docs + one owner call with the real key); keep the shape in one function so a doc change is one edit. Fallback (no key, non-2xx, bad JSON, `AbortSignal.timeout(Number(env.JEV_TIMEOUT_MS))`) → BM25 order, first 12, `path: 'bm25'`. Log `path`, ms and `usage.cost`.
- `Env`: `OPENROUTER_API_KEY` (secret, optional locally), `JEV_MODEL="typesafe/jev-1.14"`, `JEV_MIN_SCORE="0.5"`, `JEV_IMAGES="1"`, `JEV_TIMEOUT_MS="6000"`.
- Stage: `results.page` becomes a number (0, 1, 2, …); `showMore()` moves to the next 3 while any are left; `results.items` keeps everything the API returned. The "Còn N mẫu nữa" line counts what is left after the current page.

- [ ] **Step 1:** FTS5 spike on local D1 (create table, insert 2 rows, `MATCH` + `bm25`). Record the result in the report.
- [ ] **Step 2:** Failing tests: `bm25 ranks a name match above a description-only match` ("so mi trang": a white shirt before a skirt whose description says "áo sơ mi"); `quan jean puts jeans first`; `filters still apply with q`; `user text with FTS syntax (quotes, *, OR) does not error`; `rerank keeps only candidates above the threshold, best first` (mock fetch); `rerank falls back to bm25 order on timeout / error / no key`; `rerank sends one photo per candidate (matched colour) and none when JEV_IMAGES=0`; `showMore pages by 3 until none are left`.
- [ ] **Step 3:** Implement. Rebuild the seed (`npm run seed:build`), apply `migrations/0003` and the seed to local D1. Tests PASS. Commit `feat(api): bm25 search with jev rerank`.

**Bạn kiểm tra:** điền `OPENROUTER_API_KEY` vào `.dev.vars`, chạy lại dev, gõ "sơ mi trắng", "quần jean" và một câu hỏi về hình dáng ("áo thun cổ tròn kẻ sọc"): 3 thẻ đầu đúng loại đồ. Xem thời gian mỗi lần tìm trong log. Xoá key đi: tìm kiếm vẫn chạy (thứ tự BM25).

### Task 16: Outfit + bag + checkout card

**Files:** Create `src/shop/views/{Outfit,Checkout}.tsx`, `src/shop/views/checkout.test.tsx`; Modify `src/shop/layout/BagSheet.tsx` (lines, qty, "Đặt hàng" → checkout view), `src/shop/views/Focus.tsx` (after an add, show the outfit)

**Behaviour:**
- `Outfit`: base row ("Đã vào túi" + thumbnail + name, colour, size) and ≤ 3 partners as `ProductCard` with their `reason`; partner 1 carries the badge "Stylist gợi ý". Tap path: after "Thêm vào túi", when `useStage.callLive` is false, `api.getOutfit(id, color)` → `actions.showOutfit` (skip when empty); during a call the stylist calls `suggest_outfit` itself, so the view does not fetch it twice. Tapping a partner focuses it.
- `Checkout`: a white hang tag: cart lines (thumbnail, name, colour, size, qty, price), subtotal, shipping ("Miễn phí" when ≥ 500k), "Thanh toán khi nhận hàng (COD)", total (big `Price`), editable `Input`s for name / phone / address (Task 9), and "Đúng rồi, đặt hàng" (`Button` lg). The section in `checkoutCard.reading` gets the read-back highlight (butter fill + accent bar) and is scrolled into view (`block: 'nearest'`). Confirm → `api.createOrder` (`channel: 'web'` here; Task 26 sends `'voice'` + `callId`) → `useCart.clear()` → `actions.showOrder(order, 'success')`; remembers the phone in `sessionStorage` for the success/lookup views.

- [ ] **Step 1:** Failing tests: `checkout totals use shippingFee rule`; `invalid phone shows Vietnamese error`; `server 409 shows inline out-of-stock message on that line`; `reading section gets the highlight and scrolls into view`; `outfit shows partners with reasons and partner 1 has the stylist badge`; `success clears the cart and shows the order view`.
- [ ] **Step 2:** Implement. Server rules are unchanged (spec §7.4). Tests PASS. Commit `feat(shop): outfit, bag and checkout card`.

**Bạn kiểm tra:** đặt thử một đơn chỉ bằng gõ và chạm (chưa cần voice): tìm, chọn size, thêm vào túi, mở túi, "Đặt hàng", sửa số điện thoại, "Đúng rồi, đặt hàng".

### Task 17: Order success + order lookup

**Files:** Create `src/shop/views/{Success,Lookup}.tsx`, `src/shop/views/order.test.tsx`; Modify `src/shop/routes.tsx` (`/order/:code` opens the lookup view prefilled with the code)

**Behaviour:** `Success`: green "Đã đặt hàng", the order code huge in accent (Archivo 62% width, 900, one line), total, address, and the hint "Muốn xem lại đơn, cứ nói “kiểm tra đơn …” kèm số điện thoại"; sets `useStage.bloomAt` (the orb blooms in Task 28). `Lookup`: code + phone `Input`s → `api.getOrder` → status card (status in Vietnamese, lines, total, address); wrong phone or unknown code → the same not-found message (no leak). With the phone in `sessionStorage` (same browser that ordered), `/order/:code` shows the full order at once.

- [ ] **Step 1:** Failing tests: `success shows code and total`; `lookup with wrong phone shows not-found message`; `/order/:code opens lookup prefilled with the code`.
- [ ] **Step 2:** Implement. Tests PASS.
- [ ] **Step 3:** Walk the whole shop by typing and tapping at 375 px and 1280 px: welcome → typed search → focus → bag → checkout → success → lookup. Commit `feat(shop): order success and lookup`.

**Bạn kiểm tra:** đi trọn một vòng mua hàng bằng gõ + chạm trên desktop lẫn mobile. Đến đây shop chạy được mà chưa cần voice.

### Task 18: Admin API: auth + stats

**Files:** Modify `worker/routes/admin.ts`; Create `worker/lib/auth.ts`, `worker/db/admin.ts`, `worker/test/admin.auth.test.ts`

**Interfaces:** `signSession(secret, exp): Promise<string>`, `verifySession(secret, token, now): Promise<boolean>` (WebCrypto HMAC-SHA256, cookie value `exp.hmac`); middleware `requireAdmin` on `/api/admin/*` except login. `POST /api/admin/login {password}` → 204 + `Set-Cookie: cm_admin=…; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=604800` | 401; `POST /api/admin/logout`; `GET /api/admin/stats` → `{ ordersToday; revenueToday; ordersTotal; voiceShare: number /*0..1*/; callsToday }`.

- [ ] **Step 1:** Failing tests: `admin routes 401 without cookie`; `login wrong password 401, right password sets HttpOnly cookie`; `tampered or expired cookie 401`; `stats voiceShare = voice orders / all orders`.
- [ ] **Step 2:** Implement. Compare the password by HMAC-ing both values and comparing digests. Login is rate-limited through `VOICE_LIMITER` with key `admin-login` (shortcut: one shared limiter, split if it bites).
- [ ] **Step 3:** Tests PASS. Commit `feat(api): admin auth and stats`.

**Bạn kiểm tra:** đọc `worker/lib/auth.ts`, khoảng 40 dòng. Đây là phần bảo mật duy nhất của admin.

### Task 19: Admin API: products + image upload

**Files:** Modify `worker/routes/admin.ts`, `worker/db/admin.ts`; Create `worker/test/admin.products.test.ts`

**Interfaces:** `GET/POST /api/admin/products`, `PUT/DELETE /api/admin/products/:id` (DELETE sets `is_active=0`), `PUT /api/admin/products/:id/variants` (full replace; keep ids for existing SKUs; recompute `search_text`). Product payloads include the English fields, `seasons`, `role`, `formality`, `pattern`, `tags`; every write recomputes `search_text` and the product's `outfit_pairs` rows (`rule_score` from `shared/outfit.ts`; keep existing `cobuy_lift`); `POST /api/admin/images` multipart `file` (jpeg/png/webp, ≤5 MB) → `{ url: "/api/images/<uuid>.<ext>" }`.

- [ ] **Step 1:** Failing tests: `create product appears in /api/products`; `delete product hides it from /api/products`; `variant replace keeps ids for same sku`; `upload rejects 6MB and text/plain`; `uploaded image served by /api/images/:key`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(api): admin products and uploads`.

**Bạn kiểm tra:** test xanh. Phần nhìn sẽ có ở Task 22.

### Task 20: Admin API: orders + calls

**Files:** Modify `worker/routes/admin.ts`, `worker/db/admin.ts`; Create `worker/test/admin.orders.test.ts`

**Interfaces:** `GET /api/admin/orders?status=&page=`, `GET /api/admin/orders/:code`, `PATCH /api/admin/orders/:code {status}` (only `NEXT_STATUSES`; to `cancelled` calls `restockOrder`); `GET /api/admin/calls?page=`, `GET /api/admin/calls/:id` → `{ id; startedAt; endedAt; transcript; toolLog; summary; orderCode }`.

- [ ] **Step 1:** Failing tests: `cancel order restores stock`; `illegal transition delivered→pending 400`; `orders filter by status`; `call detail returns parsed transcript and toolLog`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(api): admin orders and calls`.

**Bạn kiểm tra:** test xanh.

### Task 21: Admin UI: layout, login, dashboard

**Files:** Create `src/admin/{AdminLayout,Login,Dashboard}.tsx`, `src/admin/api.ts`, `src/admin/admin.test.tsx`; Modify `src/admin/routes.tsx`

- [ ] **Step 1:** Failing tests: `401 redirects to login`; `login success goes to dashboard`; `dashboard shows stat tiles and recent orders with voice badge`.
- [ ] **Step 2:** Implement (sidebar nav: Tổng quan, Sản phẩm, Đơn hàng, Cuộc gọi). Tests PASS. Commit `feat(admin): layout, login, dashboard`.

**Bạn kiểm tra:** đặt `ADMIN_PASSWORD` và `ADMIN_SESSION_SECRET` trong `.dev.vars`, mở `/admin`, đăng nhập rồi xem số liệu.

### Task 22: Admin UI: products

**Files:** Create `src/admin/{Products,ProductEdit}.tsx`, `src/admin/products.test.tsx`; Modify `src/admin/routes.tsx`

- [ ] **Step 1:** Failing tests: `variant grid edits stock`; `image upload shows preview and adds url`.
- [ ] **Step 2:** Implement: product table with search, edit form with VI/EN tabs for name/description/material/fit plus tag/season/role/formality fields, variant grid (color VI/EN × size × stock), image upload with preview. Tests PASS. Commit `feat(admin): products`.

**Bạn kiểm tra:** sửa tồn kho của một sản phẩm, rồi mở trang sản phẩm đó bên shop để xem đã đổi chưa.

### Task 23: Admin UI: orders + calls

**Files:** Create `src/admin/{Orders,OrderDetail,Calls,CallDetail}.tsx`, `src/admin/orders.test.tsx`; Modify `src/admin/routes.tsx`

- [ ] **Step 1:** Failing tests: `order status select offers only legal next statuses`; `CallDetail renders transcript bubbles, tool log rows, summary and link to order`.
- [ ] **Step 2:** Implement. Call detail: transcript on the left, tool log + summary on the right. This is the only place the tool log is shown (spec §2 feature 5) and the demo's final screen, so give it visual polish. Tests PASS. Commit `feat(admin): orders and calls`.

**Bạn kiểm tra:** đổi trạng thái đơn bạn vừa đặt ở Task 16. Trang cuộc gọi lúc này còn trống, vì chưa có voice.

### Task 24: Voice API: session + end call + summary

**Files:** Modify `worker/routes/voice.ts` (serves `/api/voice/*` and `/api/calls/*`); Create `worker/lib/openai.ts`, `worker/test/voice.test.ts`

**Interfaces:**
- `POST /api/voice/session` → `{ clientSecret: string; expiresAt: number; callId: string; model: string; voice: string }` | 429 `RATE_LIMITED` | 502 `UPSTREAM` (any OpenAI non-2xx, including quota/budget errors). Inserts a `calls` row (uuid).
- `POST /api/calls/:id/end` body `CallEndInput` → 204 | 404 | 409 `ALREADY_ENDED`. Saves transcript/toolLog/orderCode, sets `ended_at`, then in `ctx.waitUntil` calls `summarizeCall(env, transcript)` and stores it. Accepts `navigator.sendBeacon` bodies (`text/plain` JSON).
- `mintClientSecret(env)`: `POST https://api.openai.com/v1/realtime/client_secrets` with `Authorization: Bearer ${OPENAI_API_KEY}`, body `{ expires_after: { anchor: "created_at", seconds: 60 }, session: { type: "realtime", model: env.VOICE_MODEL } }`; reads `value`, `expires_at` (verified 2026-11-26).
- `summarizeCall`: **VERIFY** the current OpenAI text endpoint (Responses API) and a cheap model id for `SUMMARY_MODEL`. Prompt: 3–5 bullet lines in the conversation's language (customer need, products discussed, outcome/order code). On failure store `summary = null`, never throw.

- [ ] **Step 1:** Failing tests (mock `fetch` to OpenAI): `returns clientSecret and creates call row`; `never returns OPENAI_API_KEY in body`; `6th request in a minute → 429` (mock limiter `{success:false}`); `OpenAI 429/5xx → 502 UPSTREAM`; `end call stores transcript and summary`; `end call twice returns 409`; `sendBeacon text/plain body accepted`; `summary failure leaves summary null`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(api): voice session and calls`.

**Bạn kiểm tra:** điền `OPENAI_API_KEY` thật vào `.dev.vars` (phần này bạn tự làm, agent không đụng tới key). Gọi `curl -X POST http://localhost:5173/api/voice/session`: kết quả phải có `clientSecret` và không chứa `sk-`.

### Task 25: Voice core: store, tool log, data tools

**Files:** Create `src/voice/store.ts`, `src/voice/toolLog.ts`, `src/voice/tools/data.ts`, `src/voice/tools/data.test.ts`

**Interfaces:**
- `useVoice` (Zustand): `status: 'idle'|'connecting'|'listening'|'thinking'|'speaking'|'ending'|'ended'|'error'` (`ending` = hanging up, `ended` = the call is over; spec §7.10 shows these as "ended"), `error: string|null`, `callId: string|null`, `muted: boolean`, `transcript: TranscriptEntry[]` (tap notes stay in it as user lines starting with "(khách chạm:"; Captions skip them, the admin shows them), `toolLog: ToolLogEntry[]` (data only: sent on hang-up and shown in the admin, never rendered in the shop; spec §2 feature 5), `lastOrderCode: string|null`, and three display fields written by both the live session (Task 27) and the replay (Task 29b), read by the orb and captions (Task 28): `levels: { user: number; ai: number }` (0..1), `caption: { role: 'user'|'assistant'; text: string; cut: boolean } | null`, `assistantDraft: string` (the stylist's current sentence as it streams; Task 29 matches it for read-back).
- `logged(name, fn)` wraps an `execute` and pushes `{name, args, result, ok, ms, at}` into `useVoice.toolLog`; sets `status: 'thinking'` while it runs.
- Data tools built with `tool({ name, description, parameters: zod, execute })` from `@openai/agents/realtime` (**VERIFY** import path and `tool` signature in the Agents SDK docs): `search_products` (with `season`), `suggest_outfit` (with `color`, `occasion`), `get_product`, `check_stock`, `add_to_cart`, `lookup_order(code, phone)`. All pass `lang` (the language the customer is speaking; a tool param defaulting to the UI language). Money params are described as "integer VND, e.g. 500000". They change the screen only through `actions` (Task 12): `search_products` → `actions.showResults(items, { color: args.color, word: args.query ?? category name + colour })` and returns up to 6 `{position, id, name, price, colors, sizesInStock}` plus `onScreen: 3`; `suggest_outfit` → `actions.showOutfit(outfit, args.occasion)`; `get_product` → `actions.focusProduct`; `add_to_cart` → `useCart.add` with the variant's `colorHex` (the fly-into-bag runs from `lastAddedAt`, Task 15); `lookup_order` → `actions.showOrder(order, 'lookup')`, not found → a sentence the AI can say, nothing shown. Tools return short plain-language JSON; errors are sentences the AI can say.

- [ ] **Step 1:** Failing tests (mock `api`, real stores): `search_products passes max_price as integer VND`; `search_products returns up to 6 with positions and shows 3 on the stage`; `search_products shows the image of the colour it searched for`; `add_to_cart with size out of stock returns stock-0 message and does not add`; `add_to_cart resolves variant by product+color+size`; `every tool call is appended to toolLog with ok/ms`; `search_products schema has the season enum`; `suggest_outfit shows base + partners on the stage with positions`; `lookup_order with wrong phone returns a not-found sentence and shows nothing`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(voice): store, tool log, data tools`.

**Bạn kiểm tra:** đọc mô tả (description) của từng tool. Đó chính là "hướng dẫn" AI đọc để biết khi nào gọi tool nào.

### Task 26: Voice core: UI tools, checkout tools, tap bridge, prompt

**Files:** Create `src/voice/tools/ui.ts`, `src/voice/tools/index.ts` (`buildTools(): Tool[]`, all 14 tools of spec §7.3), `src/voice/tap.ts`, `src/voice/prompt.ts`, `src/voice/tools/ui.test.ts`; Modify `src/shop/views/{Results,Focus,Outfit,Checkout}.tsx` (taps go through `tap`)

**Interfaces:**
- UI tools: `highlight_product`, `show_color`, `show_more`, `update_cart_item`, `view_cart` (opens the bag sheet), `prepare_checkout`, `place_order`, `end_call` (`end_call` calls a callback injected by Task 27). All change the screen through `actions`.
- `prepare_checkout` opens the card via `actions.openCheckout` and returns `{ missing: string[], readBack: string[] }`: the read-back sentences in the fixed order items, total, name, phone, address, confirm (the closing question). It also stores them in `useStage.checkoutCard.readBack` (Task 29 highlights by matching them).
- `place_order` refuses (error text) unless `useStage.checkoutCard.open`, all three fields pass `OrderInput` validation, and the cart is non-empty. On success: clears cart, stores the phone in `sessionStorage` (as Task 16 does, for Task 17), sets `lastOrderCode`, `actions.showOrder(order, 'success')`, sends `channel: "voice"` + `callId`.
- `tap(toolName, args, sentence)` and `setTapSession(s: { active(): boolean; sendText(text: string): void } | null)` (injected by Task 27 on call start, cleared on end; the same pattern as the `end_call` callback): with an active session, runs that tool's `execute` through `logged` and sends the model a short note (`s.sendText("(khách chạm: " + sentence + ")")`); without one, runs the matching `actions`/`api` path directly and logs nothing. Views call `tap` for card, colour, size, add, outfit item and the confirm button (tap = say, spec §7.3). Tests use a fake session object.
- `INSTRUCTIONS` (Vietnamese persona, spec §7.3): greet briefly; ≤3 options per turn, refer to them by on-screen position; "xem thêm" → `show_more`; ask occasion + budget if missing; remember size; prices only from tools, spoken in words; reply in the customer's language and switch if they switch; after `add_to_cart` or a pairing question call `suggest_outfit` and offer one partner with its reason; need-based questions (season, warmth, occasion) become `search_products` filters; order questions → `lookup_order`; checkout = collect name, phone, address → `prepare_checkout` → read the returned `readBack` sentences in order → only after an explicit yes call `place_order`; if the card was edited, re-read changed fields; a "(khách chạm: …)" note means the customer tapped that, so continue from it; if the user wants to stop, call `end_call`.

- [ ] **Step 1:** Failing tests: `highlight_product out of range returns error text`; `show_color with unknown color returns available colors`; `show_more replaces cards 1–3 with 4–6 or says there are no more`; `prepare_checkout returns missing fields and readBack in fixed order and stores readBack`; `place_order refuses when checkout card closed`; `place_order sends channel voice and callId and remembers the phone`; `tap without a session runs the stage action and logs nothing`; `tap with a fake session runs the tool, logs it and sends a note`; `buildTools returns 14 unique names`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(voice): ui tools, tap bridge and persona prompt`.

**Bạn kiểm tra:** đọc `src/voice/prompt.ts` bằng tiếng Việt. Đây là "tính cách" của nhân viên tư vấn; sửa câu chữ thoải mái.

### Task 27: Voice session wiring + real-API spike

**Files:** Create `src/voice/session.ts`, `src/voice/session.test.ts`, `docs/voice-tuning.md`; Modify `src/shop/layout/Dock.tsx` (temporary dev-only "Gọi thử" button, `import.meta.env.DEV`, on `/` so the spike can also type and tap on the real stage; removed in Task 28)

**Interfaces:** `startCall(opts: {audioElement: HTMLAudioElement}): Promise<void>`, `endCall(reason?: string): Promise<void>`, `sendText(text: string): void` (→ `session.sendMessage(text)`, appends a user transcript entry; used by the typed line and the tap bridge), `setMuted(muted: boolean): void` (→ `session.mute`), `getStreams(): { mic: MediaStream|null; ai: MediaStream|null }` (for the orb levels). On start it calls `setTapSession({ active, sendText })` (Task 26) and sets `useStage.callLive = true`; on end it clears both. It writes `useVoice.caption` and `useVoice.assistantDraft` from the transcript events and `status` `ended` after hang-up. They get the secret, create `RealtimeAgent({ name: "CallMind Stylist", instructions: INSTRUCTIONS, tools: buildTools() })` and `RealtimeSession(agent, { model, config: { audio: { input: { turnDetection: semantic_vad/auto + interruptResponse true, transcription: { model: "gpt-4o-transcribe", language: <UI lang> } }, output: { voice } } } })`, then connect with `{ apiKey: clientSecret }`. **VERIFY** the SDK config key names (camelCase vs snake_case), how to pass our own `audioElement`/WebRTC transport, how to read the remote audio stream, and the event names for: history/transcript updates, **user speech started** (the orb flips to listening at once on barge-in), **assistant transcript deltas** (read-back highlighting, Task 29), audio start/stop/interrupted. Map events into `useVoice.status` and `transcript`. Auto `endCall` at 10 min. `pagehide` → `sendBeacon('/api/calls/:id/end', …)` with transcript + toolLog. Session 502 → `status: 'error'`, `error: 'paused'`.

- [ ] **Step 1:** Failing tests (mock SDK + fetch): `endCall posts transcript and toolLog once even if called twice`; `session 502 sets paused error`; `auto hang-up after 10 minutes` (fake timers); `sendText forwards to session.sendMessage and appends a user transcript entry`; `setMuted toggles session.mute`; `startCall injects the tap session and sets callLive; endCall clears them`.
- [ ] **Step 2:** Implement. Tests PASS.
- [ ] **Step 3:** Owner-run spike with the real API (`npm run dev` with `.dev.vars`): one Vietnamese conversation covering spec §10 steps 2–7 via the "Gọi thử" button on `/`, one typed line, one tap on a card during the call. Also try one English turn and a mid-call switch; decide whether to keep the transcription language hint (spec §7.3). Note issues with Vietnamese turn-taking (`semantic_vad` vs `server_vad`), voice choice (`marin` vs `cedar`) and the verified event names in `docs/voice-tuning.md`.
- [ ] **Step 4:** Commit `feat(voice): realtime session wiring`.

**Bạn kiểm tra:** đây là lần đầu bạn nói chuyện được với AI. Mở `/`, bấm nút "Gọi thử", nói "tìm áo sơ mi trắng nam dưới năm trăm nghìn" rồi nghe nó trả lời; thử gõ một câu và chạm một thẻ giữa cuộc gọi.

### Task 27b: Brain agent (spec §7.12)

**Files:** Create `src/voice/brain.ts`; Modify `src/voice/session.ts`, `src/voice/prompt.ts` (split into `VOICE_INSTRUCTIONS` and `BRAIN_INSTRUCTIONS`), `src/voice/tools/ui.ts` (+ `show_all`, `filter_results`), `src/voice/tools/index.ts`, `vite.config.ts` (dev route `/api/brain/codex`), `worker/routes/voice.ts` or a new `worker/routes/brain.ts` + `worker/index.ts` (prod route `/api/brain`), `worker/env.ts` + `wrangler.jsonc` (`BRAIN_MODEL: "gpt-6.1-terra"`).

**Interfaces:** `think(text: string, signal: AbortSignal): Promise<{ say?: string; results?: { name: string; output: unknown }[] }>` in `brain.ts`. Responses API request: `{ model, instructions: BRAIN_INSTRUCTIONS, input, tools, tool_choice: "auto", parallel_tool_calls: true, reasoning: { effort: "low" }, store: false, stream: true }`; tools are `buildTools()` function tools mapped to `{ type: "function", name, description, parameters, strict }`; tool outputs go back as `function_call_output` items. Dev URL `/api/brain/codex`, prod `/api/brain`. Voice side: `RealtimeAgent` with `tools: []`, `instructions: VOICE_INSTRUCTIONS`, `turnDetection.createResponse: false`; user speech text from transport event `conversation.item.input_audio_transcription.completed`; typed lines and tap notes become a user `conversation.item.create` (no response) plus a brain turn; the voice speaks via `transport.sendEvent({ type: "response.create", response: { instructions } })`.

- [ ] **Step 1:** Implement (owner: no tests). Existing suite and `tsc -b` pass.
- [ ] **Step 2:** Controller smoke on `/` (Codex routes): "áo sơ mi trắng nam dưới năm trăm nghìn" searches at once; "cho xem hết" and "áo này có mấy màu" answer without an API call; "giày thể thao" says the shop sells clothes only; brain and filler latency recorded.

**Bạn kiểm tra:** bấm "Gọi thử", nói "áo sơ mi trắng nam dưới năm trăm nghìn": AI nói một câu chờ rồi đọc 3 món, không hỏi "cho dịp nào". Nói "áo này có mấy màu" và "cho xem hết" để nghe nó trả lời ngay.

### Task 27c: Voice-led stylist + picker agent (spec §7.13)

**Files:** Create `src/voice/tools/voice.ts` (voice tools), `src/voice/screen.ts` (screen summary for the voice); Modify `src/voice/session.ts`, `src/voice/brain.ts` (agent: request in, results / ask / cannot out), `src/voice/prompt.ts` (`VOICE_INSTRUCTIONS`, `AGENT_INSTRUCTIONS`), `src/voice/tools/ui.ts`, `src/voice/tools/index.ts`; tests in `bench/voice/`.

**Interfaces:** `RealtimeAgent({ instructions: VOICE_INSTRUCTIONS, tools: voiceTools })`, `turnDetection.createResponse: true`; `ask_agent({ request })` → `think(request, signal)` → `{ results } | { cannot: true }`; screen summary pushed with `session.update` on stage/bag change (debounced); typed lines and tap notes are user messages that trigger a response.

- [ ] **Step 1:** Implement (owner: no unit tests). Existing suite and `tsc -b` pass.
- [ ] **Step 2:** Controller runs the multi-turn cases through a live call (typed lines, Codex routes): open by number, colour change, gender ask, add to bag without size, order lookup, small talk, cannot-do; latency recorded.

**Bạn kiểm tra:** bấm "Gọi thử", nói "hello" rồi "tìm áo khoác": AI hỏi nam hay nữ. Nói "nữ", rồi "coi mẫu số 3", rồi "màu đen": AI nói đang đổi và ảnh đổi màu ngay. Hỏi "giao hàng sang Mỹ được không": AI xin lỗi không làm được.

### Task 27d: Complete combos, grid via code mode, card numbers (spec §7.8 combos, §7.13 positions/grid)

**Files:** Modify `worker/db/outfit.ts` (slot combos, pages), `worker/routes/catalog.ts` (`page`), `shared/contracts.ts` (`Outfit`), `src/lib/api.ts`, `src/shop/stage/{store.ts,actions.ts}` (grid flag, absolute positions, one shown-range helper), `src/voice/{screen.ts,brain.ts,prompt.ts}`, `src/voice/tools/{data.ts,ui.ts,voice.ts}`, `src/shop/views/{Outfit.tsx,Results.tsx}`, `worker/test/outfit.test.ts`, `bench/voice/{cases.js,run.js}`.

**Interfaces:** `GET /api/products/:id/outfit?color=&occasion=&page=&lang=` → `{ base, combos: { items: { product, color, role, reason }[] }[], page, more }`; `suggest_outfit({ product_id | query + filters, page })`; `run_code` `{ show }` → grid of ≤ 12; positions = card numbers everywhere.

- [ ] **Step 1:** Logic (Sonnet): combos, base via search, positions, grid state. Existing tests updated; `tsc -b` and `vitest` pass.
- [ ] **Step 2:** UI (Opus): combo rows, grid layout.
- [ ] **Step 3:** Controller runs the live voice cases incl. page-2 numbers, grid and combos.

**Bạn kiểm tra:** gọi, nói "gợi ý bộ đồ đi làm đẹp cho nữ": màn hình có món gốc và 3 dòng Combo 1/2/3, mỗi combo đủ áo + quần (hoặc váy); nói "thêm combo khác" ra combo mới. Tìm "áo sơ mi nam", nói "xem thêm" rồi "mở mẫu số 5": mở đúng thẻ số 5. Nói "cho xem hết các mẫu": lưới hiện tất cả.

### Task 28: Voice UI: orb, subtitles, dock

**Files:** Create `src/voice/ui/{Orb.tsx,orbRender.ts,palette.ts,Captions.tsx,CallControls.tsx,audioLevels.ts}`, `src/voice/ui/dock.test.tsx`; Modify `src/shop/layout/Dock.tsx` (mount orb, captions, controls; suggestion chip text; remove the Task 27 "Gọi thử" button), `src/shop/views/Welcome.tsx` (show and wire "Bắt đầu nói")

**Interfaces** (look and numbers: spec §7.10, `docs/design-system.md`):
- `useAudioLevels(mic, ai)`: during a live call, writes `useVoice.levels` (0..1 via WebAudio `AnalyserNode` RMS; the `AudioContext` is created inside the start tap for Safari). The orb reads only `useVoice.levels`, and the captions only `useVoice.caption`, so the replay (Task 29b) drives them the same way without a session.
- `renderOrb(ctx, s: { status; user; ai; palette: string[] /*6 dyes*/; core: string; bloom: number; t: number; reduced: boolean; scale: number })`: pure Canvas 2D drawing of the yarn ball: 72 great-circle strands in 4 depth buckets (back threads, lit core, front threads, highlight), coloured halo and contact shadow; customer strands warm white (ripple with `user`), stylist strands dyed (ripple with `ai`); thinking = faster spin and a pulsing glow; `bloom` on success. One subpath per depth run (performance).
- `paletteFor(stage, cart)`: the colour hexes of what is on stage (results: `colors[].hex`; focus: the current colour's hex; outfit: partner colours; cart: `CartLine.colorHex`) padded with the brand dyes to 6; re-dye over ~1 s.
- `Orb`: one `<canvas>` in a `<button>` (start / mute); flies between the welcome slot (big) and the dock slot (small) with a transform transition (700 ms); backing store sized to the shown size, device scale capped at 1.5; sets `useOrbAnchor`; `aria-label` follows the state. First load: the ball winds itself from one thread (the single orchestrated moment). Reduced motion: no rotation, redraw ~8 fps, voice shown as glow only.
- `Captions`: renders `useVoice.caption` one sentence at a time, word reveal, the cut line greys and ends with "—" on barge-in; skips "(khách chạm: …)" notes; `aria-hidden`; each full sentence goes to the `Announcer`. State label text ("Đang nghe bạn", "Stylist đang nói", "Cuộc gọi đã kết thúc", …) is always visible.
- `CallControls`: mute, End; the typed line routes to `sendText` during a call.
- Errors: mic denied → "Không dùng được micro. Bạn gõ hoặc chạm vào gợi ý nhé." and the typed line opens; `paused` → "Demo giọng nói đang tạm dừng" and the typed search (the "Xem demo tự chạy" offer is added in Task 29b).

- [ ] **Step 1:** Failing tests: `mic permission denied opens the typed line and stays idle`; `upstream error shows paused message and the typed search`; `orb and captions follow useVoice.levels and useVoice.caption`; `Dock hidden on /admin routes`; `paletteFor uses the color_hex of products on stage`; `renderOrb in reduced mode draws without rotation` (recording mock ctx); `captions show one sentence and mark an interrupted line`.
- [ ] **Step 2:** Implement. Tests PASS.
- [ ] **Step 3:** Measure frame rate in headless Chrome over CDP (a small script, no new dependency) at 1440 and 375: landing, cards appearing, docked speaking; target 60 fps. If it falls short, drop to 56 strands / 64 segments or a 1× backing store. Record in `docs/cv-metrics.md`. Commit `feat(voice): orb, subtitles, dock`.

**Bạn kiểm tra:** bấm "Bắt đầu nói", nói chuyện: quả cầu phản ứng theo giọng bạn và giọng AI, đổi màu theo món đồ đang nói; thử nói chen ngang khi AI đang nói; thử từ chối micro thì ô gõ mở ra.

### Task 29: Voice UI: read-back highlight, tool log hand-off

**Files:** Create `src/voice/ui/readBackSync.ts`, `src/voice/ui/readBack.test.ts`; Modify `src/voice/session.ts` (start/stop the sync with the call), `src/shop/views/Checkout.tsx` (whole-card highlight fallback)

**Interfaces** (the stage choreography and threads already exist from Tasks 11 and 15; this task only adds the read-back link):
- `readBackSection(readBack: string[], text: string): 'items'|'total'|'name'|'phone'|'address'|'confirm'|null`: pure function, `normalizeVi` prefix match of the stylist's current sentence against the stored sentences (fixed order items, total, name, phone, address, confirm).
- `startReadBackSync(): () => void`: subscribes to `useVoice.assistantDraft` and, while `useStage.checkoutCard.open`, calls `actions.setReading(readBackSection(checkoutCard.readBack, draft))`; when nothing matches while the stylist is speaking, it sets `'all'`, and `Checkout` then highlights the whole card. Started on call start, stopped on end. The replay (Task 29b) writes `assistantDraft` too, so it gets the same highlight.
- The shop renders no tool panel; `useVoice.toolLog` is only sent with the call (Task 27) and shown in the admin call detail (Task 23).

- [ ] **Step 1:** Failing tests: `readBackSection maps each read-back sentence to its section in order`; `sync highlights items→total→name→phone→address→confirm as assistantDraft advances`; `sync falls back to the whole card when nothing matches`; `no tool panel or tool log is rendered in the shop`.
- [ ] **Step 2:** Implement. Tests PASS.
- [ ] **Step 3:** Run spec §10 steps 0–11 locally; record a screen video for the owner. Commit `feat(voice): read-back highlight`.

**Bạn kiểm tra:** chạy trọn kịch bản ở spec §10 trên máy bạn, kể cả bước từ chối micro và bật giảm chuyển động. Sau khi cúp máy, mở admin xem nhật ký tool của cuộc gọi.

### Task 29b: "Watch the demo" replay

**Files:** Create `src/voice/demo/{script.ts,replay.ts}`, `src/voice/demo/replay.test.ts`; Modify `src/shop/views/Welcome.tsx` (show and wire "Xem demo tự chạy"), `src/voice/ui/CallControls.tsx` (paused state offers it)

**Interfaces:**
- `DEMO_SCRIPT: Beat[]` with `Beat { user?: string; tools: {name: string; args: object}[]; say: string | [section, string][]; cutAt?: number }`, mirroring spec §10 steps 1–7 in Vietnamese (barge-in shown by `cutAt` on the search answer).
- `startReplay({ signal })`: plays beats by writing `useVoice.caption`, `useVoice.assistantDraft`, `useVoice.levels` (simulated speech envelope) and `useVoice.status` (the same fields the live session writes, Task 28), and runs each tool's real `execute` (real API, real stock, real outfit), except `place_order`, which shows a demo success ("Đơn mẫu, bản demo không tạo đơn thật", no code) and never calls `createOrder`, and `end_call`. No OpenAI call, no `calls` row. Pause/resume; a typed line or a tap on the suggested control advances to the next beat. Hidden presenter keys: → next beat, P play/pause, R restart.

- [ ] **Step 1:** Failing tests (mock api): `replay runs search_products against the API and shows 3 cards`; `replay never calls createOrder`; `replay can be paused and resumed`; `a typed line during replay advances to the next beat`; `replay drives the orb levels and captions through useVoice`; `paused state offers watch the demo`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(voice): watch-the-demo replay`.

**Bạn kiểm tra:** tắt micro (hoặc dùng máy không có micro), bấm "Xem demo tự chạy", xem trọn kịch bản; vào admin thấy không có đơn mới nào được tạo.

### Task 30: Deploy + demo script

**Files:** Create `docs/deploy.md`, `docs/demo-script.md`; Modify `wrangler.jsonc` (real `database_id`)

- [ ] **Step 1:** Write `docs/deploy.md` with exact commands. The **owner runs** the account and secret commands: `npx wrangler d1 create callmind`; `npx wrangler r2 bucket create callmind-images`; `npx wrangler d1 migrations apply callmind --remote`; `npx wrangler d1 execute callmind --remote --file=seed/seed.sql`; `npx wrangler secret put OPENAI_API_KEY` (+ `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`); `npm run build && npx wrangler deploy`. Add the reminder to set a $5–10 monthly budget cap in the OpenAI dashboard.
- [ ] **Step 2:** After deploy: `curl https://<app>.workers.dev/api/health` → `{"ok":true}`; `/api/voice/session` body contains no `sk-`; product photos load from the deployed site.
- [ ] **Step 3:** Run spec §10 (steps 0–11) on the deployed URL on desktop Chrome and a phone (HTTPS is required for the mic): cold landing, voice, typed line with the mic denied, reduced motion, "Watch the demo", then the admin call detail with transcript, tool log and summary. Write `docs/demo-script.md`: the exact lines to say, fallback lines if the AI mishears, and a 1–2 min video shot list that opens on the orb winding itself.
- [ ] **Step 4:** Final whole-branch review (Opus). Commit `chore: deploy docs and demo script`.

**Bạn kiểm tra:** mở link `*.workers.dev` trên điện thoại và gọi thử; thử thêm "Xem demo tự chạy" khi tắt micro. Sau đó quay video 1–2 phút và đưa link vào CV.
