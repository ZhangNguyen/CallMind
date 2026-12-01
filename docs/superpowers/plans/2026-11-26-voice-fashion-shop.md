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
- **Layered order:** scaffold → data → API → design system → shop UI → admin → voice → deploy. The shop works with a mouse before voice is added.
- **Small diffs:** aim for 200–400 hand-written lines per task. Generated or data files (`package-lock.json`, `seed/seed.sql`, `seed/catalog.json`, images) don't count. If a task grows past ~500 lines, stop and split it; don't cram.
- **Stop after every task.** The controller posts: files changed, line count, and the task's **Bạn kiểm tra** steps, then waits. The owner reviews in VS Code (Source Control → Changes), then says "commit" / "tiếp" (or asks for changes). Generated files to skip while reading: `package-lock.json`, `worker-configuration.d.ts`, `seed/seed.sql`, `seed/catalog.json`, images.
- UI tasks (9–17, 21–23, 28–29) load the `ui-ux-pro-max` and `frontend-design` skills before writing UI and follow `docs/design-system.md` once it exists.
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
5. Mic denied / network drop / user closes tab mid-call → the UI returns to idle with a message, and the call is ended with its partial transcript (via `sendBeacon` on `pagehide`). → Task 28 test `mic permission denied shows error and stays idle`; Task 24 test `end call twice returns 409`.
6. OpenAI budget cap hit → `/api/voice/session` returns 502 `UPSTREAM` → the UI shows "Demo giọng nói đang tạm dừng" and the shop still works by mouse (spec §7.5). → Task 28 test `upstream error shows paused message`.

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
| 10 | Commerce components (Price, swatches, size, card) | design | 9 |
| 11 | Overlays + feedback + /styleguide | design | 10 |
| 11b | i18n: dictionary, useT, language toggle | design | 11 |
| 12 | Client API + cart store + display store | shop | 6b, 8, 11b |
| 13 | Shop layout (header, footer, cart drawer) + home | shop | 11, 12 |
| 14 | Listing + search page | shop | 13 |
| 15 | Product page | shop | 14 |
| 16 | Cart page + checkout | shop | 15 |
| 17 | Order success + order lookup | shop | 16 |
| 18 | Admin API: auth + stats | admin | 8 |
| 19 | Admin API: products + image upload | admin | 18 |
| 20 | Admin API: orders + calls | admin | 19 |
| 21 | Admin UI: layout, login, dashboard | admin | 11, 20 |
| 22 | Admin UI: products | admin | 21 |
| 23 | Admin UI: orders + calls | admin | 22 |
| 24 | Voice API: session + end call + summary | voice | 20 |
| 25 | Voice core: store, tool log, data tools | voice | 17, 24 |
| 26 | Voice core: UI tools, checkout tools, prompt | voice | 25 |
| 27 | Voice session wiring + real-API spike | voice | 26 |
| 28 | Voice UI: call button, dock, orb, transcript | voice | 27 |
| 29 | Voice UI: tool panel, checkout card, listing sync | voice | 28 |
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

**Files:** Create `docs/design-system.md`, `src/design/tokens.css`, `src/design/components/{Button,Input,Select,Badge}.tsx`, `src/design/index.ts`, `src/design/components/base.test.tsx`

- [ ] **Step 1:** Load `ui-ux-pro-max` (read `references/quick-reference.md`, grep `data/products.csv` for fashion/e-commerce, `colors.csv`, `typography.csv`) and `frontend-design`. Write `docs/design-system.md`: chosen style (clean fashion retail; the photos are white-background studio shots, so the UI must frame them well), palette tokens (light only is fine for the demo), Vietnamese-capable font pairing (full diacritics), spacing, radius, motion durations, reduced-motion rule.
- [ ] **Step 2:** Failing tests: `Button has visible focus ring class and disabled state`; `Input shows error text linked by aria-describedby`; `Select is labelled`.
- [ ] **Step 3:** Implement tokens (Tailwind theme) and the 4 components. Tests PASS. Commit `feat(ui): design tokens and base controls`.

**Bạn kiểm tra:** đọc `docs/design-system.md` (khoảng 1 trang) và góp ý về màu và font ngay lúc này. Đổi ở bước này rẻ, đổi về sau thì đắt hơn.

### Task 10: Commerce components

**Files:** Create `src/design/components/{Price,ColorSwatch,SizePicker,ProductCard}.tsx`, `src/design/components/commerce.test.tsx`

**Interfaces:** `Price({ value: number; compareAt?: number })`; `ColorSwatch({ colors: {name; hex}[]; value; onChange })`; `SizePicker({ sizes: {size: string; stock: number}[]; value; onChange })` (stock 0 = disabled, strikethrough); `ProductCard({ product: ProductSummary; highlighted?: boolean; activeColor?: string; position?: number; onClick?: () => void })`. `highlighted` and `activeColor` must animate (ring/scale + image crossfade to `colors[].image`), because voice drives them. `position` shows a small number badge (voice says "cái thứ hai").

- [ ] **Step 1:** Failing tests: `SizePicker disables sizes with stock 0`; `ProductCard renders price via formatVnd and exposes aria-current when highlighted`; `ProductCard activeColor switches image src`; `ColorSwatch has accessible name per color`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(ui): commerce components`.

**Bạn kiểm tra:** test xanh. Phần nhìn bằng mắt sẽ xem ở `/styleguide` trong Task 11.

### Task 11: Overlays + feedback + /styleguide

**Files:** Create `src/design/components/{Drawer,Dialog,Toast,Skeleton,EmptyState}.tsx`, `src/routes/styleguide.tsx`, `src/design/components/overlay.test.tsx`; Modify `src/App.tsx` (route `/styleguide`)

**Interfaces:** `Drawer({ open; onClose; side: 'right'|'left'; title; children })`, `Dialog({ open; onClose; title; children })` (focus trap, Esc closes), `useToast().show(text)`, `Skeleton`, `EmptyState({ title; action? })`.

- [ ] **Step 1:** Failing tests: `Dialog closes on Escape and returns focus`; `Drawer traps focus`; `toast appears and auto-hides`.
- [ ] **Step 2:** Implement. `/styleguide` shows every component in every state, including highlighted and color-swapped cards using 3 real seed photos.
- [ ] **Step 3:** Tests PASS. Screenshot `/styleguide` at 375 px and 1280 px; self-review against ui-ux-pro-max priority 1–3 rules (accessibility, touch targets, contrast). Commit `feat(ui): overlays and styleguide`.

**Bạn kiểm tra:** mở `http://localhost:5173/styleguide`, thu hẹp cửa sổ để xem bản mobile. Đây là lần đầu bạn thấy "gu" giao diện.

### Task 11b: i18n: dictionary, useT, language toggle

**Files:** Create `src/i18n/{vi,en,index}.ts`, `src/i18n/LangToggle.tsx`, `src/i18n/i18n.test.tsx`; Modify `src/routes/styleguide.tsx` (strings through `t()`, toggle shown)

**Interfaces:** `useLang()` (Zustand, `localStorage` key `cm_lang`, default `vi`, try/catch) → `{ lang: 'vi'|'en'; setLang }`; sets `document.documentElement.lang`. `useT()` → `t(key, vars?)`; `en.ts` is typed `Record<keyof typeof vi, string>` so a missing key fails `tsc`. `LangToggle` = small VI/EN segmented control.

- [ ] **Step 1:** Failing tests: `toggle switches text and html lang`; `choice survives reload and storage throwing`; `t interpolates {vars}`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(ui): i18n dictionary and language toggle`.

**Bạn kiểm tra:** mở `/styleguide`, bấm VI/EN thấy chữ đổi theo.

### Task 12: Client API + cart store + display store

**Files:** Create `src/lib/api.ts`, `src/cart/store.ts`, `src/shop/state/display.ts`, `src/cart/store.test.ts`, `src/shop/state/display.test.ts`

**Interfaces (Tasks 25–29 drive these, keep exact names):**
- `api`: `listProducts(q: ProductQuery)`, `getProduct(slug)`, `getProductById(id)`, `listCategories()`, `getOutfit(id, color?, occasion?)`, `createOrder(input: OrderInput)`, `getOrder(code, phone)`; throws `ApiRequestError { status; error; details }`. Every catalog call adds the current `useLang().lang`.
- `useCart` (Zustand, persisted to `localStorage` key `cm_cart`, try/catch): `lines: CartLine[]` where `CartLine { variantId; productId; slug; name; color; size; unitPrice; qty; image }`; `add(line)`, `setQty(variantId, qty)` (0 removes), `clear()`, `subtotal()`, `open: boolean`, `setOpen(b)`, `lastAddedAt: number`.
- `useDisplay` (Zustand): `products: ProductSummary[] | null` (null = listing uses its URL query), `highlighted: number|null` (1-based), `colorOverride: Record<number,string>`, `detail: ProductDetail|null`, `checkoutCard: {open: boolean; name: string; phone: string; address: string}`; setters `showProducts`, `highlight`, `setColor`, `openDetail`, `openCheckoutCard(partial)`, `updateCheckoutCard(partial)`, `closeCheckoutCard`, `reset`.

- [ ] **Step 1:** Failing tests: `cart add same variant merges qty (max 10)`; `cart survives reload via localStorage and survives storage throwing`; `subtotal sums lines`; `api throws ApiRequestError with server error code` (mock fetch); `highlight out of range is ignored by store`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(shop): client api and stores`.

**Bạn kiểm tra:** chỉ cần test xanh. Task này chưa có gì để nhìn.

### Task 13: Shop layout + home

**Files:** Create `src/shop/layout/{ShopLayout,Header,Footer,CartDrawer}.tsx`, `src/shop/pages/Home.tsx`, `src/shop/layout/layout.test.tsx`; Modify `src/shop/routes.tsx`

- [ ] **Step 1:** Failing tests: `header shows cart count and opens drawer`; `cart drawer lists lines, qty change updates subtotal`; `home renders categories from api`.
- [ ] **Step 2:** Implement. Header: logo, category nav, search box (→ `/search?q=`), cart button with count badge that bumps on `lastAddedAt`. Home: hero, category tiles (using seed photos), "Mới về" row of 8 products. Mobile first.
- [ ] **Step 3:** Tests PASS. Commit `feat(shop): layout and home`.

**Bạn kiểm tra:** mở `/`, thấy trang chủ có ảnh thật; bấm giỏ hàng thì mở ngăn kéo (giỏ còn trống).

### Task 14: Listing + search page

**Files:** Create `src/shop/pages/Listing.tsx`, `src/shop/components/Filters.tsx`, `src/shop/pages/Listing.test.tsx`; Modify `src/shop/routes.tsx` (`/c/:category`, `/search`)

- [ ] **Step 1:** Failing tests: `filter change updates URL query`; `renders from useDisplay.products when set, else from URL`; `empty result shows EmptyState`.
- [ ] **Step 2:** Implement: filter sidebar (category, gender, color, size, price range, occasion, season; a bottom sheet on mobile), sort, pagination, skeletons. Cards show `position` numbers 1..n.
- [ ] **Step 3:** Tests PASS. Commit `feat(shop): listing and search`.

**Bạn kiểm tra:** `/c/ao-so-mi`, lọc màu trắng + giá dưới 500k; `/search?q=so mi`.

### Task 15: Product page

**Files:** Create `src/shop/pages/ProductPage.tsx`, `src/shop/pages/ProductPage.test.tsx`; Modify `src/shop/routes.tsx` (`/p/:slug`)

- [ ] **Step 1:** Failing tests: `choosing a color swaps the main image`; `size with stock 0 cannot be selected`; `add to cart adds the right variant and opens drawer`; `unknown slug shows not-found state`.
- [ ] **Step 2:** Implement: gallery by color, color swatches, size picker with stock ("Chỉ còn 1" when stock = 1), description/material/fit, add to cart, and a "Phối cùng" / "Complete the look" row from `getOutfit` (follows the selected color; hidden when empty). Extra test: `outfit row shows partners with reasons`.
- [ ] **Step 3:** Tests PASS. Commit `feat(shop): product page`.

**Bạn kiểm tra:** mở một sản phẩm, đổi màu thì ảnh đổi theo; chọn size rồi thêm vào giỏ.

### Task 16: Cart page + checkout

**Files:** Create `src/shop/pages/{CartPage,Checkout}.tsx`, `src/shop/pages/Checkout.test.tsx`; Modify `src/shop/routes.tsx` (`/cart`, `/checkout`)

- [ ] **Step 1:** Failing tests: `checkout totals use shippingFee rule`; `invalid phone shows Vietnamese error`; `server 409 shows inline out-of-stock message on that line`; `success clears cart and navigates to /order/:code`.
- [ ] **Step 2:** Implement. Checkout: name, phone, address, note; COD only; order summary with shipping line ("Miễn phí" at ≥ 500k).
- [ ] **Step 3:** Tests PASS. Commit `feat(shop): cart and checkout`.

**Bạn kiểm tra:** đặt thử một đơn bằng chuột.

### Task 17: Order success + order lookup

**Files:** Create `src/shop/pages/{OrderSuccess,OrderLookup}.tsx`, `src/shop/pages/Order.test.tsx`; Modify `src/shop/routes.tsx` (`/order/:code`, `/orders/lookup`)

- [ ] **Step 1:** Failing tests: `success page shows code and total`; `lookup with wrong phone shows not-found message`.
- [ ] **Step 2:** Implement. Success page remembers the phone used at checkout in `sessionStorage` to show full details; otherwise shows code + "tra cứu đơn" link.
- [ ] **Step 3:** Tests PASS. Walk the whole shop by mouse at 375 px and 1280 px: home → listing → product → cart → checkout → success → lookup. Commit `feat(shop): order success and lookup`.

**Bạn kiểm tra:** đi trọn một vòng mua hàng bằng chuột trên cả desktop lẫn mobile. Đến đây shop đã chạy được mà chưa cần voice.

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
- [ ] **Step 2:** Implement. Call detail: transcript on the left, tool log + summary on the right. This is the demo's final screen, so give it visual polish. Tests PASS. Commit `feat(admin): orders and calls`.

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
- `useVoice` (Zustand): `status: 'idle'|'connecting'|'listening'|'speaking'|'ending'|'error'`, `error: string|null`, `callId: string|null`, `transcript: TranscriptEntry[]`, `toolLog: ToolLogEntry[]`, `showToolPanel: boolean`, `lastOrderCode: string|null`.
- `logged(name, fn)` wraps an `execute` and pushes `{name, args, result, ok, ms, at}` into `useVoice.toolLog`.
- Data tools built with `tool({ name, description, parameters: zod, execute })` from `@openai/agents/realtime` (**VERIFY** import path and `tool` signature in the Agents SDK docs): `search_products` (with `season`), `suggest_outfit` (with `color`, `occasion`), `get_product`, `check_stock`, `add_to_cart`. All pass `lang` (the language the customer is speaking; a tool param defaulting to the UI language). Money params are described as "integer VND, e.g. 500000". `search_products` calls `useDisplay.showProducts` and returns at most 6 items `{position, id, name, price, colors, sizesInStock}`. Tools return short plain-language JSON; errors are sentences the AI can say.

- [ ] **Step 1:** Failing tests (mock `api`, real stores): `search_products passes max_price as integer VND`; `search_products shows results in useDisplay and returns positions 1..n (≤6)`; `add_to_cart with size out of stock returns stock-0 message and does not add`; `add_to_cart resolves variant by product+color+size`; `every tool call is appended to toolLog with ok/ms`; `search_products schema has the season enum`; `suggest_outfit shows base + partners in useDisplay with positions`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(voice): store, tool log, data tools`.

**Bạn kiểm tra:** đọc mô tả (description) của từng tool. Đó chính là "hướng dẫn" AI đọc để biết khi nào gọi tool nào.

### Task 26: Voice core: UI tools, checkout tools, prompt

**Files:** Create `src/voice/tools/ui.ts`, `src/voice/tools/index.ts` (`buildTools(): Tool[]`, all 12 tools of spec §7.3), `src/voice/prompt.ts`, `src/voice/tools/ui.test.ts`

**Interfaces:**
- UI tools: `highlight_product`, `show_color`, `update_cart_item`, `view_cart`, `prepare_checkout`, `place_order`, `end_call` (`end_call` calls a callback injected by Task 27).
- `place_order` refuses (error text) unless `useDisplay.checkoutCard.open`, all three fields pass `OrderInput` validation, and the cart is non-empty. On success: clears cart, sets `lastOrderCode`, navigates to `/order/:code`, sends `channel: "voice"` + `callId`.
- `INSTRUCTIONS` (Vietnamese persona, spec §7.3): greet briefly; ≤3 options per turn, refer to them by on-screen position; ask occasion + budget if missing; remember size; prices only from tools, spoken in words; reply in the customer's language and switch if they switch; after `add_to_cart` or a pairing question call `suggest_outfit` and offer one partner with its reason; need-based questions (season, warmth, occasion) become `search_products` filters; checkout = collect name, phone, address → `prepare_checkout` → read back items, total, name, phone, address → only after an explicit yes call `place_order`; if the card was edited, re-read changed fields; if the user wants to stop, call `end_call`.

- [ ] **Step 1:** Failing tests: `highlight_product out of range returns error text`; `show_color with unknown color returns available colors`; `prepare_checkout returns missing fields`; `place_order refuses when checkout card closed`; `place_order sends channel voice and callId`; `buildTools returns 12 unique names`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(voice): ui tools and persona prompt`.

**Bạn kiểm tra:** đọc `src/voice/prompt.ts` bằng tiếng Việt. Đây là "tính cách" của nhân viên tư vấn; sửa câu chữ thoải mái.

### Task 27: Voice session wiring + real-API spike

**Files:** Create `src/voice/session.ts`, `src/voice/session.test.ts`, `docs/voice-tuning.md`; temporary debug button on `/styleguide` (removed in Task 28)

**Interfaces:** `startCall(opts: {audioElement: HTMLAudioElement}): Promise<void>`, `endCall(reason?: string): Promise<void>`. They get the secret, create `RealtimeAgent({ name: "CallMind Stylist", instructions: INSTRUCTIONS, tools: buildTools() })` and `RealtimeSession(agent, { model, config: { audio: { input: { turnDetection: semantic_vad/auto + interruptResponse true, transcription: { model: "gpt-4o-transcribe", language: <UI lang> } }, output: { voice } } } })`, then connect with `{ apiKey: clientSecret }`. **VERIFY** the SDK config key names (camelCase vs snake_case), how to pass our own `audioElement`/WebRTC transport, and the event names for history/transcript updates and audio start/stop/interrupted. Map events into `useVoice.status` and `transcript`. Auto `endCall` at 10 min. `pagehide` → `sendBeacon('/api/calls/:id/end', …)`. Session 502 → `status: 'error'`, `error: 'paused'`.

- [ ] **Step 1:** Failing tests (mock SDK + fetch): `endCall posts transcript once even if called twice`; `session 502 sets paused error`; `auto hang-up after 10 minutes` (fake timers).
- [ ] **Step 2:** Implement. Tests PASS.
- [ ] **Step 3:** Owner-run spike with the real API (`npm run dev` with `.dev.vars`): one Vietnamese conversation covering spec §10 steps 2–7 via the debug button. Also try one English turn and a mid-call switch; decide whether to keep the transcription language hint (spec §7.3). Note issues with Vietnamese turn-taking (`semantic_vad` vs `server_vad`) and voice choice (`marin` vs `cedar`) in `docs/voice-tuning.md`.
- [ ] **Step 4:** Commit `feat(voice): realtime session wiring`.

**Bạn kiểm tra:** đây là lần đầu bạn nói chuyện được với AI. Bấm nút debug, nói "tìm áo sơ mi trắng nam dưới năm trăm nghìn" rồi nghe nó trả lời. Giao diện voice lúc này còn thô; phần giao diện đẹp làm ở Task 28–29.

### Task 28: Voice UI: call button, dock, orb, transcript

**Files:** Create `src/voice/ui/{CallButton,VoiceDock,Orb,TranscriptPanel}.tsx`, `src/voice/ui/audioLevels.ts`, `src/voice/ui/dock.test.tsx`; Modify `src/shop/layout/ShopLayout.tsx` (mount `VoiceDock`; never under `/admin`); remove the Task 27 debug button

**Interfaces:** `useAudioLevels(mic: MediaStream|null, ai: MediaStream|null): { user: number; ai: number }` (0..1 via WebAudio `AnalyserNode`, rAF-throttled). `Orb` renders the two levels in two distinct colors with a reduced-motion fallback. `VoiceDock` = floating call button → expanded dock with orb, live transcript (auto-scroll, partial text dimmed), mute, hang up. Error states: mic denied → "Bạn cần cho phép micro…"; `paused` → "Demo giọng nói đang tạm dừng, bạn vẫn mua bằng chuột được nhé".

- [ ] **Step 1:** Failing tests: `mic permission denied shows error and stays idle`; `upstream error shows paused message`; `VoiceDock hidden on /admin routes`; `transcript auto-scrolls to newest`.
- [ ] **Step 2:** Implement. Tests PASS. Commit `feat(voice): dock, orb, transcript`.

**Bạn kiểm tra:** bấm nút gọi trên shop, xem orb phản ứng theo giọng bạn và giọng AI; thử nói chen ngang khi AI đang nói.

### Task 29: Voice UI: tool panel, checkout card, listing sync

**Files:** Create `src/voice/ui/{ToolPanel,CheckoutCard}.tsx`, `src/voice/ui/panel.test.tsx`; Modify `src/voice/ui/VoiceDock.tsx` (tool-panel toggle, shortcut `` ` ``), `src/shop/pages/Listing.tsx` (voice results replace the grid smoothly and scroll the highlighted card into view; navigate to listing when voice shows products from another page), `src/shop/layout/Header.tsx` (cart bump)

**Interfaces:** `ToolPanel` lists `useVoice.toolLog` (name, args JSON, duration, failed calls styled as errors). `CheckoutCard` = modal bound to `useDisplay.checkoutCard`, editable fields, cart lines and total, big "Xác nhận" button that does the same as a spoken yes.

- [ ] **Step 1:** Failing tests: `ToolPanel renders args JSON and duration, failed calls styled as error`; `CheckoutCard edits update useDisplay.checkoutCard`; `voice products replace listing grid and highlighted card gets aria-current`.
- [ ] **Step 2:** Implement. Tests PASS.
- [ ] **Step 3:** Run spec §10 steps 1–8 locally; record a screen video for the owner. Commit `feat(voice): tool panel, checkout card, listing sync`.

**Bạn kiểm tra:** chạy trọn kịch bản 8 bước ở spec §10 trên máy bạn. Đây là bản demo hoàn chỉnh.

### Task 30: Deploy + demo script

**Files:** Create `docs/deploy.md`, `docs/demo-script.md`; Modify `wrangler.jsonc` (real `database_id`)

- [ ] **Step 1:** Write `docs/deploy.md` with exact commands. The **owner runs** the account and secret commands: `npx wrangler d1 create callmind`; `npx wrangler r2 bucket create callmind-images`; `npx wrangler d1 migrations apply callmind --remote`; `npx wrangler d1 execute callmind --remote --file=seed/seed.sql`; `npx wrangler secret put OPENAI_API_KEY` (+ `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`); `npm run build && npx wrangler deploy`. Add the reminder to set a $5–10 monthly budget cap in the OpenAI dashboard.
- [ ] **Step 2:** After deploy: `curl https://<app>.workers.dev/api/health` → `{"ok":true}`; `/api/voice/session` body contains no `sk-`; product photos load from the deployed site.
- [ ] **Step 3:** Run spec §10 on the deployed URL on desktop Chrome and a phone (HTTPS is required for the mic). Write `docs/demo-script.md`: the exact lines to say, fallback lines if the AI mishears, and a 1–2 min video shot list.
- [ ] **Step 4:** Final whole-branch review (Opus). Commit `chore: deploy docs and demo script`.

**Bạn kiểm tra:** mở link `*.workers.dev` trên điện thoại và gọi thử. Sau đó quay video 1–2 phút và đưa link vào CV.
