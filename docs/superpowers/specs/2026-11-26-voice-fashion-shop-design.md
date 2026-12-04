# CallMind MVP — Voice Fashion Shop: Design

Status: draft for review · Date: 2026-11-26 · Updated 2026-12-02 (voice-first UI, §7.10) · Repo state: data and API done (plan Tasks 0–8); UI and voice not started

## 1. Intent

Build a voice-first fashion store: the screen is a single stage controlled by the conversation (§7.10). Products, sizes, outfit, cart, the checkout read-back and the order appear only when the customer asks, and leave when they are no longer needed. The customer can do the whole purchase **by voice**: find products, ask about size/stock, add to cart, confirm and place an order. It is a demo of CallMind's voice agent, but the shop itself (catalog, stock, orders, admin) must be real enough that the owner can later start selling on it.

Audience: recruiters opening the public link from the owner's CV (no account, no passcode), plus a 1–2 min recorded demo video as backup. Success = they watch someone shop by talking, interrupt the AI mid-sentence, see the screen follow the conversation, and then see the order and call summary appear in the admin.

## 2. Goals

The six demo features (agreed 2026-11-26):

1. **Voice-driven UI.** The stage starts empty except for the orb. "áo sơ mi trắng dưới 500k" brings out at most 3 numbered cards; "cái thứ hai" focuses card #2 (colours, sizes with stock); "màu đen thì sao" swaps the image color; adding to the cart flies the item into the bag; at checkout an order card appears, is read back section by section, and the customer says "đúng rồi, đặt đi".
2. **Smooth barge-in.** The user interrupts while the AI talks; the AI stops at once and changes course.
3. **Fast response with a live visual.** The orb is a yarn ball: the customer's thread is warm white, the stylist's threads are dyed in the colours of the garments on stage; each reacts to its own voice. Subtitles show the live transcript one sentence at a time.
4. **Consultant persona.** Asks about the occasion and budget, remembers the size within the call, answers "need-based" questions ("có áo nào mặc mùa đông không?") from product tags, suggests outfit pairings from a rule-based outfit endpoint (§7.8), reads out 2–3 options, never 10, and answers in the customer's language (Vietnamese or English).
5. **"What the AI did" log (admin only, owner decision 2026-12-02).** Every tool call is recorded (`name, args, result, ok, ms`), e.g. `search_products(color: "trắng", max_price: 500000)`, and shown in the admin call detail next to the transcript. The shopper's screen has no tool panel; every price, stock and total the shopper sees still comes from a tool result.
6. **Complete ending.** After hang-up the order shows in the admin with the call summary, transcript and tool log.
7. **Same flow without a voice.** A typed line (same session) and tap-to-say on every visible control; a "Watch the demo" replay for visitors without a mic.

Shop scope ("real enough to sell"):
- Storefront: one stage at `/` with views: welcome, results (≤ 3 cards + "xem thêm"), product focus (colours, sizes with per-variant stock), outfit, bag sheet, checkout read-back card (editable, COD), order success, order lookup by code and phone (also at `/order/:code`).
- Admin: password login, dashboard stats, product CRUD with variants and image upload, order list/detail with status changes, call list/detail (transcript, tool log, summary, linked order).

## 3. Non-goals (this phase)

Online payment (VNPay/MoMo), customer accounts, shipping-carrier integration, email/SMS, returns, languages other than Vietnamese and English, semantic/vector search (revisit if the catalog grows past ~1,000 products), telephony (Asterisk), mobile app, multi-tenant, a conventional browse UI (category pages, filter sidebar, pagination, mouse-only checkout page). The data model must not block adding payment, accounts or shipping later.

## 4. Anti-goals

- The AI states a price, stock level or policy that is not from a tool result.
- An order is created without the customer's explicit verbal confirmation of the items, total, name, phone and address.
- The OpenAI API key reaches the browser, or a public demo link lets strangers burn the owner's credit without limit.
- The AI reads long lists or sounds robotic.

## 5. Constraints

- Deploy on Cloudflare. Per Cloudflare docs, new apps should use **Workers with static assets**, not Pages.
- Voice uses the owner's own OpenAI API key, stored only as a Worker secret.
- Workers Free plan limits: 10 ms CPU per request, 100k requests/day, 50 subrequests/request. D1 Free: 500 MB per database, 50 queries per invocation.
- Languages: Vietnamese (default) and English, for the shop UI, admin UI, product data and voice (§7.7). Code, identifiers and docs are in English.
- Prices are integer VND.

## 6. Approaches considered

**Backend and hosting**
- A. *One Cloudflare Worker (TypeScript): React SPA as static assets + Hono API + D1 + R2* — **chosen.** It is native to Cloudflare, uses one language end to end, has no server to run, and costs nothing at demo traffic.
- B. Python FastAPI on Python Workers. Python Workers exist, but the OpenAI voice SDK and the UI are TypeScript, so this means two languages. FastAPI was a suggestion in the original context, not a hard requirement.
- C. FastAPI + PostgreSQL in Docker on a VM, with the frontend on Cloudflare. This contradicts the "deploy on Cloudflare" requirement and adds ops work.

**Voice transport**
- A. *Browser ↔ OpenAI Realtime over WebRTC using the OpenAI Agents SDK (`@openai/agents/realtime`: `RealtimeAgent`, `RealtimeSession`); the Worker only mints a short-lived client secret* — **chosen.** OpenAI recommends this for browser voice agents. Audio never touches our server, so latency is lowest. Interruption and truncation of unplayed audio are automatic over WebRTC.
- B. Raw WebRTC + `oai-events` data channel. More control, but we would rebuild what the SDK already does.
- C. Relay audio through a Worker/Durable Object WebSocket. Adds latency, uses more CPU and cost, and needs manual truncation. Kept for the future telephony phase, not used now.

**Database:** D1 (SQLite) instead of PostgreSQL. It is free and native, and its batch is a transaction. Postgres (Neon + Hyperdrive) stays an option if we outgrow D1.

## 7. Decisions

### 7.1 Architecture
```
Browser (React SPA)
  ├─ shop UI / admin UI ──fetch──► Worker /api/* (Hono) ──► D1 (data), R2 (images)
  └─ voice: RealtimeSession ──WebRTC──► OpenAI Realtime
         ▲ client secret from POST /api/voice/session (Worker → OpenAI /v1/realtime/client_secrets)
         └─ tools run IN THE BROWSER: data tools call the same public /api the UI uses; UI tools change client state
```
Voice tools get no privilege the UI form doesn't already have. All price, stock and total rules are enforced in the API.

### 7.2 Stack
Vite + React + TypeScript, `@cloudflare/vite-plugin`, `wrangler.jsonc`, Hono, D1, R2, zod (shared validation and SDK tool schemas), Zustand (cart and voice state, because voice tools mutate UI outside React), React Router, Tailwind CSS, Vitest 4 + `@cloudflare/vitest-plugin`, Testing Library. The UI design system is produced with the installed `ui-ux-pro-max` skill.

### 7.3 Voice agent
- Model `gpt-realtime-2.1`, voice `marin` (alternative `cedar`). Both are config vars (`VOICE_MODEL`, `VOICE_NAME`) so they can be swapped after a Vietnamese listening test.
- Turn detection: `semantic_vad`, eagerness `auto`, `interrupt_response: true`. Fallback is `server_vad` with `silence_duration_ms: 500` if Vietnamese turn-taking feels off.
- User transcription: `gpt-4o-transcribe`, language hint = the UI language at call start (`vi` or `en`). **VERIFY** in the Task 27 spike whether a fixed hint garbles the other language; if so, omit the hint (auto-detect).
- Client secret: minted per call with `expires_after.seconds = 60`. The client hangs up automatically at 10 minutes.
- Tools (in the browser):

| Tool | Kind | Effect |
|---|---|---|
| `search_products(query?, category?, gender?, color?, size?, min_price?, max_price?, occasion?, season?)` | data+UI | API search (BM25 + Jev rerank, §7.11); returns every match above the threshold with positions; shows positions 1–3 on the stage plus the count of the rest; each card shows the image of the colour that matched the `color` filter (the API's `image` is the first colour). Need-based questions map to filters/tags ("mùa đông" → `season: "mua-dong"`) |
| `show_more()` | UI | replaces the 3 cards on screen with the next 3 of the last search (never more than 3 cards on screen); error text if there are none |
| `suggest_outfit(product_id, color?, occasion?)` | data+UI | outfit endpoint (§7.8); shows the base item plus up to 3 partners on the stage with positions; returns compact list with a short reason per partner |
| `get_product(product_id)` | data+UI | focuses that product on the stage; returns colors, sizes, stock per variant |
| `check_stock(product_id, color, size)` | data | returns stock for one variant |
| `highlight_product(position)` | UI | highlights card N (1-based) of the displayed list; error text if out of range |
| `show_color(product_id, color)` | UI | swaps the card/focus image to that color |
| `add_to_cart(product_id, color, size, qty)` | data+UI | validates variant and stock via API; adds to cart; the item flies into the bag |
| `update_cart_item(product_id, color, size, qty)` | UI | qty 0 removes |
| `view_cart()` | UI | opens the bag sheet; returns lines and subtotal |
| `prepare_checkout(customer_name?, phone?, address?)` | UI | opens the editable order-confirmation card prefilled with voice data; returns missing fields and the read-back sentences in fixed order; the card highlights the section being read back |
| `place_order()` | data+UI | only when the card is open and valid; POSTs order with `channel: "voice"`; shows success |
| `lookup_order(code, phone)` | data+UI | `GET /api/orders/:code?phone=`; shows the order status card; never reveals an order without the matching phone |
| `end_call()` | UI | ends the session gracefully |

- Every tool's `execute` goes through one wrapper that writes `{name, args, result, ms, ok}` to the tool log (feature 5). The log does not depend on SDK event names; it is kept in the voice store and sent on hang-up (no live panel for shoppers).
- Tap = say: visible controls (card, colour, size, outfit item, "Đúng rồi, đặt hàng") call the same tool functions through the wrapper and send the model a short note of what was tapped. Typed input uses `session.sendMessage(text)`; mute uses `session.mute()`. Without a live session, taps run the stage actions directly.
- Persona prompt (written in Vietnamese, exact copy fixed in the voice task): a friendly sales consultant at the shop; replies in the language the customer speaks (Vietnamese or English) and switches if they switch; tools are called with `lang` set to that language; short sentences; at most 3 options per turn, referred to by on-screen position; asks occasion and budget when unclear; remembers the customer's size; reads prices naturally ("bốn trăm chín mươi nghìn"); never states price, stock or policy without a tool result; after an add-to-cart, or when asked how to wear/pair something, calls `suggest_outfit` and suggests one pairing with its reason; before `place_order`, reads back in a fixed order (items, total, name, phone, address), then asks and waits for an explicit yes.
- Address/phone captured by voice are error-prone, so the confirmation card is **editable**: the customer may type corrections, and the AI re-reads after an edit.

### 7.4 Commerce rules
- Shipping fee 30,000 VND; free when subtotal ≥ 500,000 VND.
- Payment: COD only.
- Order code: `CM-` + 6 chars from `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`.
- VN phone: `^(0|\+84)(3|5|7|8|9)\d{8}$`.
- Server recomputes all prices and totals from the DB. Client-sent prices are ignored.
- Stock: `variants.stock` has `CHECK (stock >= 0)`. The order insert and stock decrements run in one D1 batch (a transaction), so an oversell fails the whole batch and returns 409.
- Order statuses: `pending → confirmed → shipping → delivered`, or `cancelled` from any status before `delivered`. Cancelling restores stock.

### 7.5 Admin and abuse protection
- Admin login: one password (`ADMIN_PASSWORD` secret). The session cookie `cm_admin` holds `exp.hmac` (HMAC-SHA256 with `ADMIN_SESSION_SECRET`), `HttpOnly; Secure; SameSite=Strict`, valid 7 days.
- Voice session endpoint: Workers rate-limit binding `VOICE_LIMITER` (5 per 60 s, global key). No passcode (owner decision 2026-12-01): the link is fully public. Cost guard is the rate limit, the 10-minute auto hang-up, and a hard monthly budget cap of about $5–10 in the OpenAI dashboard; when the cap is hit, calls fail and the UI must show a friendly "voice demo is paused" message and offer "Watch the demo" plus a typed search that runs the same search as `api.listProducts({ q })` without the voice session.
- Call summary: on hang-up the client posts the transcript and tool log. The Worker asks an OpenAI text model (`SUMMARY_MODEL` var) for a 3–5 line summary, written in the language of the conversation, inside `waitUntil`. Calls can only be ended once (`ended_at IS NULL`).

### 7.6 Data model (D1)
`categories(id, slug, name, name_en, sort)` · `products(id, slug, name, name_en, description, description_en, category_id, gender['men'|'women'|'unisex'], price, material, material_en, fit, fit_en, occasions(JSON array), seasons(JSON array), role['top'|'bottom'|'dress'|'outer'|'other'], formality(1–3), pattern['plain'|'pattern'], tags(JSON {vi: string[], en: string[]}), search_text (accent-stripped, both languages, for search), is_active, created_at)` · `variants(id, product_id, color, color_en, color_hex, size, sku UNIQUE, stock CHECK>=0)` · `outfit_pairs(product_id, partner_id, rule_score REAL, cobuy_lift REAL NULL, PRIMARY KEY(product_id, partner_id))` · `product_images(id, product_id, color NULL, url, sort)` · `orders(id, code UNIQUE, customer_name, phone, address, note, status, subtotal, shipping_fee, total, payment_method['cod'], channel['web'|'voice'], call_id NULL, created_at, updated_at)` · `order_items(id, order_id, variant_id, product_name, color, size, unit_price, qty)` · `calls(id, started_at, ended_at, transcript JSON, tool_log JSON, summary, order_code NULL)`.

New columns arrive in `migrations/0002_enrich.sql` (0001 stays as committed). Admin product edit must keep `search_text` in sync with names, descriptions, colors and tags.

### 7.7 Languages (owner decision 2026-12-01)
- Vietnamese is the default; English is the second language. A VI/EN toggle in the shop and admin header, stored in `localStorage` key `cm_lang`; `<html lang>` follows it.
- All UI copy goes through one dictionary (`src/i18n/vi.ts`, `src/i18n/en.ts`, typed so EN cannot miss a key) and a `useT()` hook. No i18n library.
- Catalog endpoints take `?lang=vi|en` (default `vi`) and return the same contract shapes with localized `name`, `description`, `material`, `fit`, category names and color names. Color/variant identity is the variant id; tools and filters accept a color name in either language.
- Prices stay integer VND in both languages (`formatVnd`). Order items snapshot names in the language used at order time.

### 7.8 Tags and outfits
- **Tags** (seeded once, reviewable in `seed/products.vi.json`): `seasons` from `mua-he | mua-dong | quanh-nam`; `role`; `formality` 1 (casual) – 3 (formal); `pattern`; bilingual synonym `tags` ("giữ ấm"/"warm", "thoáng mát"/"breathable"). They are inferred from H&M `product_type_name`, `graphical_appearance_name`, `section_name`, `detail_desc`, material and the photos. Nothing is invented that the source does not support (no fabric weight, stretch or body-type claims unless the description says so). `search_text` includes names, descriptions, materials, colors and tags in both languages, so "áo giữ ấm" and "warm jacket" both match. `ProductQuery` gains `season`.
- **Outfit algorithm (owner decision 2026-12-01: algorithms only, no trained model, no LLM choosing items).** The voice LLM only turns speech into a `suggest_outfit` call and speaks the result; the algorithm picks the items. Four parts:
  1. **Knowledge-based rules.** Hard filters (pair dropped if any fails): same gender (or unisex); complementary roles (top → bottom, + outer; bottom → top, + outer; dress → outer; outer → top + bottom, or dress); partner has stock; never two patterned items. `rule_score` (0–1) = occasion overlap, same season, formality difference (0 best, > 1 scores 0). Static parts are computed at seed time and stored in `outfit_pairs` (only pairs that pass the static filters are stored).
  2. **Color harmony** from `color_hex` (HSL hue on the color wheel), computed per request because it depends on the chosen color: one neutral with a colour is high but below tone-on-tone, two neutrals score lower (so all-neutral outfits do not dominate); (neutral = one list in `shared/rules.ts`: trắng, đen, be, kem, xám, navy, nâu and EN names, normalized prefix match; plus low saturation); tone-on-tone (same hue, different lightness) is best; same hue with similar lightness is low ("same", matchy); analogous (hue Δ ≤ 30°) good; complementary (Δ ≈ 180° ± 20°) lower; two saturated colors at any other Δ are penalized. For each partner the best-scoring of its in-stock colors is chosen and returned.
  3. **Co-purchase (association rules) from H&M behavior.** Offline, once, with DuckDB over the H&M `transactions` parquet (same HF mirror as §9.1, 7 files ≈ 0.9 GB, ~31M purchases): count pairs of our catalog's articles bought by the same customer on the same day, aggregated to product level, cross-role pairs only; `cobuy_lift = P(A∧B) / (P(A)·P(B))`, kept only with ≥ N co-purchases (N fixed in the task after looking at the counts), else NULL. Seasonal weighting: count winter-item pairs only in Nov–Feb transactions. Output `seed/cobuy.json` (committed); the seed loads it into `outfit_pairs.cobuy_lift`. This is the "items purchased together" candidate source used by top H&M Kaggle solutions, here restricted to outfit-compatible pairs.
  4. **Blend + diversity.** `score = 0.4·rule + 0.3·color + 0.3·cobuy_norm` (cobuy normalized to 0–1 by log-lift; NULL → weight re-spread over the other two). Optional `occasion` query param filters/boosts partners for that occasion. Selection is greedy MMR: the next item must not repeat the role+color family of an item already chosen. Weights live in one constant.
- **Outfit endpoint** `GET /api/products/:id/outfit?color=&occasion=&lang=` → `{ base: ProductSummary, items: { product: ProductSummary, color: string, reason: string }[] }` (≤ 3, 404 for unknown/inactive id). `reason` is one short localized sentence from the strongest component (e.g. "Quần navy trung tính, hợp áo sơ mi trắng đi làm" / "Khách hay mua cùng nhau"). At most 3 D1 queries; scoring of ≤ ~50 candidates stays well inside the 10 ms CPU limit.
- **Complete combos (owner decision 2026-12-03; replaces the single list of ≤ 3 partners and the endpoint shape above).** One outfit = the base plus one partner per slot, so it is wearable: base `bottom` → `top` (required) + `outer` (optional); base `top` → `bottom` (required) + `outer` (optional); base `dress` → `outer` (required); base `outer` → `top` + `bottom` (required), or a `dress` alone; base `other` → one best partner. Partner scores against the base are as above; a combo also scores the colour harmony between its partners (never two patterned items in a combo, base included). Combos are ranked by the mean partner score plus that partner-to-partner harmony, then picked greedily so no `top`, `bottom` or `dress` repeats across combos (an `outer` may repeat only when no unused one fits). The endpoint takes `page` (default 1, 3 combos per page, up to 3 pages) and returns `{ base, combos: { items: { product, color, role, reason }[] }[], page, more }`; a base with no complete combo returns `combos: []`. Each item keeps its reason sentence.
- **Base without a product id** (`suggest_outfit` with no `product_id`): the base is the top result of the real search (BM25 + Jev rerank, §7.11) for a short Vietnamese description built from the request (e.g. "quần tây nữ công sở thanh lịch"), not the first filter match, so words like "đẹp", "thanh lịch" count.
- **Metrics for `docs/cv-metrics.md`:** share of catalog products with ≥ 1 co-purchase partner, number of transactions scanned and scan time, and a hand check of the top pick for 10 products.

### 7.9 Catalog size and categories (owner decision 2026-12-01)
300 products, about 80% from popular categories and 20% from less common ones. Category supply was checked in the H&M articles parquet: it counts multi-color solid, melange or denim products per `product_type_name`.

| Group | Slug | VI / EN name | H&M product types | Products | Role | Price band (VND) | Sizes |
|---|---|---|---|---|---|---|---|
| popular | `ao-thun` | Áo thun / T-shirts & tops | T-shirt, Top, Vest top, Polo shirt | 45 | top | 149k–349k | S M L XL |
| popular | `ao-so-mi` | Áo sơ mi / Shirts & blouses | Shirt, Blouse | 35 | top | 299k–599k | S M L XL |
| popular | `quan` | Quần / Trousers & shorts | Trousers, Shorts | 55 (≥ 8 men's formal trousers/chinos) | bottom | 249k–699k | 29 30 31 32 34 |
| popular | `vay-dam` | Váy & đầm / Dresses & skirts | Dress, Skirt | 45 | dress / bottom (skirt) | 299k–899k | S M L XL |
| popular | `ao-khoac` | Áo khoác / Jackets & coats | Jacket, Coat, Blazer | 30 | outer | 499k–1.5M | S M L XL |
| popular | `ao-len` | Áo len & hoodie / Knitwear & hoodies | Sweater, Cardigan, Hoodie | 30 | top (cardigan: outer) | 299k–699k | S M L XL |
| less common | `jumpsuit` | Jumpsuit & yếm / Jumpsuits & dungarees | Jumpsuit/Playsuit, Dungarees | 15 | dress | 399k–799k | S M L XL |
| less common | `legging` | Legging / Leggings | Leggings/Tights | 15 | bottom | 149k–349k | S M L XL |
| less common | `do-boi` | Đồ bơi / Swimwear | Swimsuit, Bikini top, Swimwear bottom | 15 | other | 199k–499k | S M L XL |
| less common | `do-ngu` | Đồ ngủ / Sleepwear | Pyjama set | 15 | other | 249k–549k | S M L XL |

- Role `other` exists for swimwear and sleepwear: those products never enter `outfit_pairs`.
- Picks are deterministic. Each product needs ≥ 2 colors (at most 3 photos kept) and a men/women balance where the category has both. The existing demo guarantees still hold: ≥ 4 white men's shirts under 500k, one also black, plus stock-0 and stock-1 variants.
- Expected size is about 900 photos and ~45 MB of WebP, which is fine for Workers static assets.
- Content (VI/EN names, descriptions, tags, seasons, role, formality, pattern) is written by 3 Sonnet agents in parallel, 100 products each, into separate files. The owner reviews a sample.

### 7.10 Voice-first UI "Sợi chỉ" (owner decision 2026-12-02)
Owner decision 2026-12-02: voice-first "Sợi chỉ" UI, chosen after three prototype rounds (proposal and prototype notes in `docs/superpowers/specs/2026-12-02-voice-first-proposal.md` (prototype: `docs/prototypes/voice-first/index.html`)).
- **One stage, one calm background** for the whole visit: lilac mist `#ECE9F2` → `#F3F1F8`. It never changes or animates. Colour lives in the orb, the number tags, the giant type and the success moment. All text meets WCAG AA on it. Product photos are never tinted (white-bordered prints).
- **Orb:** a Canvas 2D yarn ball (lit core, halo). Customer thread warm white; stylist threads dyed with the `color_hex` of the garments on stage plus brand dyes. States idle / connecting / listening / thinking / speaking / ended, always also shown as text. Big in the middle at rest; docks next to the subtitles when the stage has content.
- **Choreography:** things come out of the orb on a thread (≤ 3 cards per turn) and go back into it when no longer needed. The words the customer asked for are printed huge, one shade darker than the background (decorative, `aria-hidden`).
- **Inputs:** voice, a typed line (same session), a suggestion chip with the next likely line, and tap = say on every visible control. "Watch the demo" replays the §10 script against the real API with no OpenAI call and no real order.
- **Tool log:** not shown to shoppers; stored with the call and shown in the admin call detail (feature 5).
- **Quality floor:** native controls; a polite live region for what appears and each full sentence (subtitles are `aria-hidden`); reduced motion = fades only and a still orb; 375–1440 px; 60 fps target; no new npm dependencies.
- The admin stays a conventional UI.

### 7.11 Search ranking: BM25 + Jev rerank (owner decision 2026-12-02)
The first search (substring `LIKE` per word, newest first) returned products that only mention a word in their description or colour list ("sơ mi trắng" → skirts whose description says "phối với áo sơ mi"). Replaced by two stages, used by the typed search, the voice `search_products` tool and the replay alike:
1. **BM25 (D1 FTS5).** A `products_fts` table over two accent-stripped columns: `title` (VI + EN names and category) and `body` (the existing `search_text`). Query words are accent-stripped with `normalizeVi` and OR-ed; rank with `bm25(products_fts, 10, 1)` (title weighs 10× body). The structured filters (category, gender, price, colour, size, occasion, season) apply in the same SQL. Keep the **top 30** candidates.
2. **Jev rerank (OpenRouter).** Model `typesafe/jev-1.14` (var `JEV_MODEL`) through OpenRouter's Decisions API. One yes/no question per candidate ("does this product match what the shopper asked for?") over the candidate's text (name, category, colours, material, fit, tags, short description) **and its photo** (owner decision 2026-12-02: shoppers may ask about looks — "cổ tròn", "kẻ sọc", "dáng rộng" — that only the photo shows). One photo per candidate: the colour the shopper asked for, else the first (`public/products/*.webp`, ~800×1200, ~44 kB). In prod the photo goes as its public URL; on localhost (not reachable from OpenRouter) as a base64 data URL. Var `JEV_IMAGES` (`"1"`/`"0"`) turns photos off without a code change. OpenRouter notes that requests with images run in Jev's long-context mode (slower), so the timeout is a var (`JEV_TIMEOUT_MS`, start 6000) and latency is measured in `docs/cv-metrics.md`. Owner: Jev handles Vietnamese well. Keep candidates whose probability ≥ `JEV_MIN_SCORE` (var, start 0.5, tuned on a small VI query set), sorted by probability. The API returns all of them.
- **Fallback:** no `OPENROUTER_API_KEY`, an error, or no answer within `JEV_TIMEOUT_MS` → the BM25 order (top 12), so search never breaks; the worker logs which path ran.
- **No text query** (filters only) → no BM25, no Jev; filters + newest as before.
- **Stage paging:** the stage still shows 3 cards at a time; "xem thêm" / `show_more()` moves to the next 3 until none are left (replaces the old "≤ 6, two pages").
- **Secrets/vars:** `OPENROUTER_API_KEY` is a secret (`.dev.vars` locally, `wrangler secret put` in prod; the owner sets it). `JEV_MODEL`, `JEV_MIN_SCORE` are `vars`.
- The Decisions API is marked alpha by OpenRouter: the exact request and response JSON are **VERIFY** items, checked against the OpenRouter Jev docs and one real call by the owner before the client is finalised.
- Admin product edit (Task 19) keeps `products_fts` in sync, like `search_text`.

### 7.12 Brain agent: voice speaks, a text model decides (owner decision 2026-12-02)
*Superseded by §7.13 (2026-12-03) for who listens and who talks; code mode, endpoints and the tool set below still apply.*
The search benchmark (`docs/search-benchmark.md`) showed the realtime model searched in only 16 of 32 requests (it asked "cho dịp nào?" instead) and sent category names the API cannot read. Owner decision: split the work between two models that run side by side.
- **Voice** (`gpt-realtime-2.1`, §7.3) only listens and speaks. It has **no tools** and turn detection runs with `createResponse: false`, so it never answers on its own; the client tells it what to say with `response.create`.
- **Brain** (`gpt-6-luna`, reasoning `low`) gets every user turn as text (speech transcript, typed line, tap note), the last 12 transcript lines and a **stage snapshot** (view, cards on screen with positions, ids, prices, colours, sizes; all loaded results; the product in focus; the bag). It calls the §7.3 tools (same functions, same logged wrapper) and two local ones:
  - `show_all()`: returns every loaded result of the last search (no API call). The stage keeps showing 3 cards; a grid of all results is a later UI task.
  - `filter_results(min_price?, max_price?, color?, size?, gender?)`: filters the loaded results in memory and shows them (no API call).
  Questions the snapshot already answers ("áo này có mấy màu?", "cái thứ hai giá bao nhiêu?") need no tool: the brain answers from the snapshot.
- **One turn:** the brain starts at once. At the same moment (speech committed, or a typed line; not a tap note) the voice speaks a short acknowledgement that echoes the customer's words and states no fact; the answer is queued after it. If gender is unknown and the request depends on it, the brain asks one short question instead of calling a tool. The brain's tool calls run in order; one more brain round only if a tool failed or found nothing (at most 2 extra rounds). Then the voice speaks: from the tool results (it phrases them), or the brain's own short sentence when no tool ran. A newer user turn cancels an older unfinished one (barge-in).
- **Brain rules** (prompt): search first, ask after (at most one question, after cards are on screen); category as a slug from the list; words the filters cannot hold go into `query`; a product type the shop does not sell gets "cửa hàng chỉ bán quần áo"; never invent price, stock or reasons.
- **Endpoints:** dev `POST /api/brain/codex` (vite plugin, owner's Codex quota like `/api/voice/codex-call`, local only); prod `POST /api/brain` (Worker, `OPENAI_API_KEY`, model var `BRAIN_MODEL`, `VOICE_LIMITER`, request size cap, model and `max_output_tokens` forced by the server). Both speak the OpenAI Responses API (streamed).
- **Code mode** (owner decision 2026-12-03): tool `run_code({ code })` lets the brain write a JS function body over the data the page already has: `data = { results, onScreen, focus, outfit, cart }` (API results and frontend state only; never the customer's name, phone, address, tokens or storage). It runs in a fresh Web Worker made from a Blob, with network, storage and nested-worker globals removed from `self` and `WorkerGlobalScope.prototype` (fetch, XMLHttpRequest, WebSocket, EventSource, importScripts, indexedDB, caches, BroadcastChannel, Worker), a 1000 ms limit (then `terminate()`), and output capped at 4 kB. If it returns `{ show: number[] }`, ids that exist in `data.results` are shown on the stage in that order; anything else goes back to the brain as the tool output. State changes (cart, checkout, order) stay with the fixed tools. Owner accepts the residual risk: the code only sees non-sensitive data and every server route already treats the browser as untrusted.
- Measured in the spike (2026-12-02): one brain decision ~2.3 s total, first byte 0.6-1.1 s; `áo sơ mi trắng nam dưới năm trăm nghìn` -> `{query:"áo sơ mi", gender:"men", color:"trắng", max_price:500000}`.

### 7.13 Voice-led: the stylist talks, a picker agent fetches (owner decision 2026-12-03)
Like a shop: the **voice is the sales assistant** who talks to the customer and knows the floor (what is on screen); the **agent is the stock picker** in the back who fetches and acts. Only the voice hears the customer; the agent never talks to the customer.
- **Voice** (`gpt-realtime-2.1`, turn detection `createResponse: true`): answers on its own, in whatever language the customer speaks. It knows the shop basics (clothes only, the categories, the colour names) and the **screen**: after every stage or bag change the client sends a compact summary (view; cards on screen with position, name, price, colours, sizes; the open product with its shown colour, colours and sizes; the outfit; the bag) as part of its instructions (`session.update`). It leads like a shop assistant ("want me to open number 3?", "this one comes in black, white and grey, which do you like?"), asks for anything missing (gender, size, name, phone, address), and fills the wait with short, varied holding lines.
- **Voice tools** (instant, no model call): `open_item(position, color?)` opens a card on screen (shown colour kept unless a colour is named), `change_color(color, position?)` (the open product, or a card), `show_more()`, `highlight_product(position)`, `end_call()` (only on a clear goodbye), and `ask_agent(request)`.
- **`ask_agent(request)`**: the voice writes a plain request ("search women's winter jackets under 700000", "is size L of the open product in stock", "add the open product in black size M to the bag", "prepare checkout: name …, phone …, address …", "place the order", "which loaded item is cheapest"). The voice says a holding line, then calls it. The **agent** (`gpt-6-luna`, reasoning low, Responses API, same endpoints as §7.12) keeps its own history for the call, sees the stage snapshot, and acts only through tools: the §7.3 / §7.12 tools, and **code mode** (`run_code`, §7.12) for anything the tools cannot do but the frontend data can answer. Beyond that (no tool and no frontend data can do it) it calls no tool, and `ask_agent` returns `{ cannot: true }`: the voice says it cannot do that. A missing detail comes back as `{ ask }` (e.g. gender, via the search tool's gate, or `ask_customer`), which the voice asks. Search keeps BM25 + Jev rerank inside the API (§7.11); Jev does not call tools.
- **Checkout:** the voice collects name, phone and address, then `ask_agent` → `prepare_checkout`; the voice reads `readBack` in order; on a clear yes, `ask_agent` → `place_order`.
- **Greeting:** the voice greets first on connect (§10 step 1), in the shop's language setting; later turns follow the customer.
- Text the agent writes is never spoken; it is kept in the tool log as `ignored` for debugging.
- **Positions are the numbers printed on the cards (owner decision 2026-12-03).** Results are numbered over the whole loaded list: page 2 shows 4, 5, 6, and the voice, the screen summary, the agent snapshot, `open_item`, `change_color` and `highlight_product` all use those numbers. In the outfit view the base is 1 and the combo items follow in order (combo 1's items, then combo 2's, …).
- **Grid through code mode.** When the customer wants to see many at once ("show me all of them", "more suggestions"), the agent uses `run_code` and returns `{ show: [ids] }`; the screen shows every returned item (up to 12) as a grid numbered 1..N, with no paging (`show_more` then says everything is already shown). Paging 3 at a time stays the default after a search.
- **Outfit view:** the base on top, then one row per combo ("Combo 1", "Combo 2", "Combo 3") listing its items with their reasons. "More combos" asks the agent for the next page of the same base.
- **Back (owner decision 2026-12-03).** The stage keeps a short history (last 10 screens: results with their page or grid, the open product, the outfit). The customer may say "back" or only describe the earlier screen ("show combo 2 again", "never mind this shirt", "the list from before"); the voice maps it to `go_back(to, combo)`: `to` = the kind of screen (results, outfit, product) or null for the previous one, `combo` = a combo to bring into view after returning to the outfit. The screen summary lists the screens it can go back to. Restoring does not call the agent.
- **Combo in view.** When the voice talks about a combo it calls `show_combo(n)`: the outfit view scrolls that combo row into view and marks it, so the customer never has to scroll. The voice mentions every combo on screen briefly, not only the first.

### 7.14 Voice-only stylist (owner decision 2026-12-03)

The realtime voice is the only model.

**Tools.** It calls every tool itself:
- search, outfit, open, colour, stock, bag, refine (filter/sort) of loaded results;
- screen controls (`screen`: close, close_bag, prev, grid; plus show_more, show_combo, go_back, highlight_product, view_cart);
- checkout, order lookup, end call.

**Ids.** Tools take card numbers, "the open item" or bag line numbers, never product ids.

**Prompt and screen context.** Its instructions are static. What the customer sees is sent as one system conversation item ("SCREEN NOW") that is replaced on every stage or bag change, so the instructions + tools prefix stays cached. Truncation uses `retention_ratio` 0.8.

**Checkout.** `place_order` requires the open confirmation card and an unchanged bag since `prepare_checkout`.

**Out of scope.** Questions the shop cannot answer (shipping abroad, returns...) get a short apology. When a screen request cannot be done, the voice says in one sentence what it can do, from the `can` list.

Code mode (`run_code`) is removed. The voice knows only what is on screen: tool results and SCREEN NOW list just the cards on screen (plus `more`, the count of loaded results not shown). Counting, comparing and sorting over all results go through `refine_results`, which puts the answer on screen.

**Size.** `add_to_cart` adds only if the customer said the size in this call (spoken, typed or a tap); otherwise it returns an `ask` listing the sizes and adds nothing.

**Language.** The reply language is the shop language (`useLang`), auto-switched from the customer's words (typed or transcribed); the model reads it as `speak` in SCREEN NOW and in every tool result, and no tool takes a `lang` parameter.

**Colours.** Colours are resolved exactly in code from Vietnamese or English names (`shared/colors.ts`, no fuzzy matching); an unknown colour returns the available ones, never a near match.

## 8. Left to the builder
Visual style follows §7.10 and `docs/design-system.md`; component breakdown inside views, seed product names and descriptions (300 products across 10 categories per §7.9, Vietnamese and English, realistic VND prices, tags per §7.8; source data and photos per §9.1), copy text outside the persona prompt.

## 9. Open questions (owner)
1. ~~Product photos~~ — decided 2026-12-01: the H&M Kaggle catalog, via two Hugging Face mirrors (verified 2026-12-01):
   - Metadata: `dinhlnd1610/HM-Personalized-Fashion-Recommendations`, file `articles/train-00000-of-00001.parquet` (7 MB, 105,542 articles / 47,224 products). `product_code` groups color variants; each `article_id` is one color, with `prod_name`, `product_type_name`, `index_group_name`, `graphical_appearance_name`, `colour_group_name`, `detail_desc`.
   - Photos: `Nonna123321/hm_images`, file `images.zip` (30 GB, 105,187 entries, path `images/<first 3 digits>/<article_id 10 digits>.jpg`, about 1166–1420 × 1750 px studio shots on white). Do not download the whole zip: read single files over HTTP range requests (central directory listing takes ~7 s).
   - Not usable: `Qdrant/hm_ecommerce_products` image URLs (S3 bucket deleted, `NoSuchBucket`); `stephenhoang/hm-fashion-images-demo` (167×250 px only); `tomytjandra/h-and-m-fashion-caption` (high-res but no `article_id`, only 52 multi-color groups).
   - Licensing is not a concern for this CV demo (owner's call). Pick 300 models per §7.9 (≥2 colors, solid/melange/denim appearance). The data has no VND price, size or stock: the seed generates those (price bands by category), and names/descriptions are rewritten in Vietnamese from `detail_desc`. Missing or bad color photos are generated with GPT Image 2 on the owner's machine. Fallback if the zip mirror disappears: Kaggle CLI per-file download with the owner's Kaggle account.
2. Custom domain vs `*.workers.dev` — default `*.workers.dev`; a custom domain can be added later without code changes.
3. ~~Passcode~~ — decided 2026-12-01: no passcode.

## 10. Acceptance (demo script, run manually on the deployed site)
0. Cold load on a laptop → within 5 s a first-time visitor sees what to do (talk or watch) without reading more than one sentence.
1. Tap the orb or "Bắt đầu nói" → AI greets within ~1.5 s, orb reacts to both voices.
2. "Mình muốn tìm áo sơ mi trắng nam đi làm, dưới 500 nghìn" → ≤3 options spoken, the orb docks and 3 matching cards (white photos) come out of it; the admin call detail later shows `search_products` with `max_price: 500000`.
3. Interrupt mid-sentence with "thôi cho xem màu khác" → AI audio stops within ~300 ms and it answers the new request.
4. "Cái thứ hai còn size L không" → card 2 focused, stock from DB spoken and shown on the size chips.
4a. "Xem thêm" → cards 1–3 go back into the orb and cards 4–6 come out.
5. "Màu đen thì sao" → image switches to black.
6. "Thêm vào giỏ" → the item flies into the bag and the subtotal updates; the outfit appears (admin log shows `suggest_outfit`); AI suggests one pairing with a reason.
6a. "Có áo nào mặc mùa đông không?" → the admin log shows `search_products` with `season: "mua-dong"`; only warm items (coats, padded/wool/lined jackets) are shown.
6b. Switch to English: "Do you have a warm jacket for men?" → AI answers in English, cards show English names.
7. "Đặt hàng" → AI asks for name/phone/address, card shows them, AI reads back and each section is highlighted while it is read; the confirm button is visible before the customer says yes → success view with order code.
8. Hang up → admin shows the order (channel voice), and the call with transcript, tool log and summary within ~30 s.
8a. New call: "Kiểm tra đơn <code>, số <phone>" → the order status card appears; a wrong phone shows nothing.
9. Deny the mic → the typed line opens and the same order can be placed by typing and tapping.
10. With reduced motion on (OS setting), the same script completes with fades only.
11. "Watch the demo" with no mic plays the script to the end and creates no order.
