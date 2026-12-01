# CallMind MVP — Voice Fashion Shop: Design

Status: draft for review · Date: 2026-11-26 · Repo state: empty (nothing implemented yet)

## 1. Intent

Build a fashion store website that looks and works like a real shop, where a customer can do the whole purchase **by voice**: find products, ask about size/stock, add to cart, confirm and place an order. It is a demo of CallMind's voice agent, but the shop itself (catalog, cart, checkout, admin) must be real enough that the owner can later start selling on it.

Audience: recruiters opening the public link from the owner's CV (no account, no passcode), plus a 1–2 min recorded demo video as backup. Success = they watch someone shop by talking, interrupt the AI mid-sentence, see the screen follow the conversation, and then see the order and call summary appear in the admin.

## 2. Goals

The six demo features (agreed 2026-11-26):

1. **Voice-driven UI.** "áo sơ mi trắng dưới 500k" shows products; "cái thứ hai" highlights card #2; "màu đen thì sao" swaps the image color; the cart updates live; at checkout an order summary card appears and the customer says "đúng rồi, đặt đi".
2. **Smooth barge-in.** The user interrupts while the AI talks; the AI stops at once and changes course.
3. **Fast response with a live visual.** An orb/waveform reacts to both the user's and the AI's voice; the transcript streams in real time.
4. **Consultant persona.** Asks about the occasion and budget, remembers the size within the call, suggests outfit pairings, and reads out 2–3 options, never 10.
5. **"What the AI is doing" panel.** Shows tool calls live, e.g. `search_products(color: "trắng", max_price: 500000)`. It can be toggled.
6. **Complete ending.** After hang-up the order shows in the admin with the call summary and transcript.

Shop scope ("like a real shop"):
- Storefront: home, category listing with filters/sort, search, product detail (gallery, color swatches, size picker, per-variant stock), cart drawer and page, checkout (COD), order success page, order lookup by code and phone.
- Admin: password login, dashboard stats, product CRUD with variants and image upload, order list/detail with status changes, call list/detail (transcript, tool log, summary, linked order).

## 3. Non-goals (this phase)

Online payment (VNPay/MoMo), customer accounts, shipping-carrier integration, email/SMS, returns, multi-language UI, telephony (Asterisk), mobile app, multi-tenant. The data model must not block adding payment, accounts or shipping later.

## 4. Anti-goals

- The AI states a price, stock level or policy that is not from a tool result.
- An order is created without the customer's explicit verbal confirmation of the items, total, name, phone and address.
- The OpenAI API key reaches the browser, or a public demo link lets strangers burn the owner's credit without limit.
- The AI reads long lists or sounds robotic.

## 5. Constraints

- Deploy on Cloudflare. Per Cloudflare docs, new apps should use **Workers with static assets**, not Pages.
- Voice uses the owner's own OpenAI API key, stored only as a Worker secret.
- Workers Free plan limits: 10 ms CPU per request, 100k requests/day, 50 subrequests/request. D1 Free: 500 MB per database, 50 queries per invocation.
- Conversation language is Vietnamese. Code, identifiers and docs are in English.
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
- User transcription: `gpt-4o-transcribe`, language `vi`.
- Client secret: minted per call with `expires_after.seconds = 60`. The client hangs up automatically at 10 minutes.
- Tools (in the browser):

| Tool | Kind | Effect |
|---|---|---|
| `search_products(query?, category?, gender?, color?, size?, min_price?, max_price?, occasion?)` | data+UI | API search; shows results (max 6) on screen; returns compact top-6 with display positions |
| `get_product(product_id)` | data+UI | opens product detail panel; returns colors, sizes, stock per variant |
| `check_stock(product_id, color, size)` | data | returns stock for one variant |
| `highlight_product(position)` | UI | highlights card N (1-based) of the displayed list; error text if out of range |
| `show_color(product_id, color)` | UI | swaps the card/detail image to that color |
| `add_to_cart(product_id, color, size, qty)` | data+UI | validates variant and stock via API; adds to cart; cart animates |
| `update_cart_item(product_id, color, size, qty)` | UI | qty 0 removes |
| `view_cart()` | UI | returns lines and subtotal |
| `prepare_checkout(customer_name?, phone?, address?)` | UI | opens the editable order-confirmation card prefilled with voice data; returns missing fields |
| `place_order()` | data+UI | only when the card is open and valid; POSTs order with `channel: "voice"`; shows success |
| `end_call()` | UI | ends the session gracefully |

- Every tool's `execute` goes through one wrapper that writes `{name, args, result, ms, ok}` to the tool log (feature 5). The log does not depend on SDK event names.
- Persona prompt (Vietnamese, exact copy fixed in the voice task): a friendly sales consultant at the shop; short sentences; at most 3 options per turn; asks occasion and budget when unclear; remembers the customer's size; reads prices naturally ("bốn trăm chín mươi nghìn"); never states price, stock or policy without a tool result; suggests one pairing after an add-to-cart; before `place_order`, reads back the items, total, name, phone and address and waits for an explicit yes.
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
- Voice session endpoint: Workers rate-limit binding `VOICE_LIMITER` (5 per 60 s, global key). No passcode (owner decision 2026-12-01): the link is fully public. Cost guard is the rate limit, the 10-minute auto hang-up, and a hard monthly budget cap of about $5–10 in the OpenAI dashboard; when the cap is hit, calls fail and the UI must show a friendly "voice demo is paused" message.
- Call summary: on hang-up the client posts the transcript and tool log. The Worker asks an OpenAI text model (`SUMMARY_MODEL` var) for a 3–5 line Vietnamese summary inside `waitUntil`. Calls can only be ended once (`ended_at IS NULL`).

### 7.6 Data model (D1)
`categories(id, slug, name, sort)` · `products(id, slug, name, description, category_id, gender['men'|'women'|'unisex'], price, material, fit, occasions(JSON array), search_text (accent-stripped, for Vietnamese search), is_active, created_at)` · `variants(id, product_id, color, color_hex, size, sku UNIQUE, stock CHECK>=0)` · `product_images(id, product_id, color NULL, url, sort)` · `orders(id, code UNIQUE, customer_name, phone, address, note, status, subtotal, shipping_fee, total, payment_method['cod'], channel['web'|'voice'], call_id NULL, created_at, updated_at)` · `order_items(id, order_id, variant_id, product_name, color, size, unit_price, qty)` · `calls(id, started_at, ended_at, transcript JSON, tool_log JSON, summary, order_code NULL)`.

## 8. Left to the builder
Visual style (decided in the design-system task with ui-ux-pro-max), component breakdown inside pages, seed product names and descriptions (about 40 products across 4–6 categories, Vietnamese, realistic VND prices; source data and photos per §9.1), copy text outside the persona prompt.

## 9. Open questions (owner)
1. ~~Product photos~~ — decided 2026-12-01: the H&M Kaggle catalog, via two Hugging Face mirrors (verified 2026-12-01):
   - Metadata: `dinhlnd1610/HM-Personalized-Fashion-Recommendations`, file `articles/train-00000-of-00001.parquet` (7 MB, 105,542 articles / 47,224 products). `product_code` groups color variants; each `article_id` is one color, with `prod_name`, `product_type_name`, `index_group_name`, `graphical_appearance_name`, `colour_group_name`, `detail_desc`.
   - Photos: `Nonna123321/hm_images`, file `images.zip` (30 GB, 105,187 entries, path `images/<first 3 digits>/<article_id 10 digits>.jpg`, about 1166–1420 × 1750 px studio shots on white). Do not download the whole zip: read single files over HTTP range requests (central directory listing takes ~7 s).
   - Not usable: `Qdrant/hm_ecommerce_products` image URLs (S3 bucket deleted, `NoSuchBucket`); `stephenhoang/hm-fashion-images-demo` (167×250 px only); `tomytjandra/h-and-m-fashion-caption` (high-res but no `article_id`, only 52 multi-color groups).
   - Licensing is not a concern for this CV demo (owner's call). Pick ~45 models with ≥2 colors and solid/plain appearance. The data has no VND price, size or stock: the seed generates those (price bands by category), and names/descriptions are rewritten in Vietnamese from `detail_desc`. Missing or bad color photos are generated with GPT Image 2 on the owner's machine. Fallback if the zip mirror disappears: Kaggle CLI per-file download with the owner's Kaggle account.
2. Custom domain vs `*.workers.dev` — default `*.workers.dev`; a custom domain can be added later without code changes.
3. ~~Passcode~~ — decided 2026-12-01: no passcode.

## 10. Acceptance (demo script, run manually on the deployed site)
1. Click call → AI greets within ~1.5 s, orb reacts to both voices.
2. "Mình muốn tìm áo sơ mi trắng nam đi làm, dưới 500 nghìn" → ≤3 options spoken, matching cards on screen, tool panel shows `search_products` with `max_price: 500000`.
3. Interrupt mid-sentence with "thôi cho xem màu khác" → AI audio stops within ~300 ms and it answers the new request.
4. "Cái thứ hai còn size L không" → card 2 highlighted, stock from DB spoken.
5. "Màu đen thì sao" → image switches to black.
6. "Thêm vào giỏ" → cart badge animates; AI suggests one pairing.
7. "Đặt hàng" → AI asks for name/phone/address, card shows them, AI reads back, customer says yes → success screen with order code.
8. Hang up → admin shows the order (channel voice), and the call with transcript, tool log and summary within ~30 s.
