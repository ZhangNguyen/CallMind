# Voice-Only Stylist Implementation Plan (Tasks V0–V5)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking. Read the main plan's "How this plan runs" and "Global Constraints" first (`docs/superpowers/plans/2026-11-26-voice-fashion-shop.md`): every rule there still applies (Sonnet 5.5 coder, effort medium; Sonnet reviewer; strictly sequential; **implementers never commit**; `git add -N` new files; stop after every task; record real numbers in `docs/cv-metrics.md`).

**Goal:** Drop the picker agent (`ask_agent` → `brain.ts`, spec §7.12/§7.13). The realtime voice model (`gpt-realtime-2.1`) does everything itself with one tool set. Two more aims: the voice should never be stuck on a screen request ("đóng lại", "tắt giỏ", "cho xem hết", "quay lại trang trước"), and the voice prompt should stay cache-friendly.

**Owner decision (2026-12-03):** "code theo hướng không dùng ask agent". Why: `ask_agent` turns take 1.6–6.0 s, while voice tools take 0–90 ms (cv-metrics 27c). The old 13/32 voice-only search score predates the gender gate, the English prompts and §7.13, so it is not a fair argument any more. V4 measures both designs on the same cases. If voice-only falls clearly behind on search, the owner decides whether search alone goes back to an agent (see V4's gate).

**Prerequisite:** the Task 27c/27d work in `git status` is committed by the owner first. Every V task starts from a clean tree.

## Architecture after this plan

```
customer speech / typed line / tap
        │
        ▼
gpt-realtime-2.1 (RealtimeSession, createResponse: true)
  instructions = VOICE_INSTRUCTIONS (STATIC, never re-sent)
  tools        = voiceTools (18, no product ids anywhere)
  conversation = … + one system item "SCREEN NOW" (replaced on every stage/bag change)
        │ tool calls (browser, logged())
        ▼
stage actions / cart store / api.ts  ──►  Worker /api/*
```

- **No product ids reach the model.** Tools take the number printed on a card (`position`), or `null` = the item that is open, or a bag `line` number. Ids are resolved in the browser.
- **Screen controls** come from one pure table (`src/shop/stage/controls.ts`). The voice reaches them through `screen({ action })`, and the Screen-now item lists the verbs that are available right now (`can`).
- **Tap = say** uses the same voice tools (`tap.ts` resolves `voiceTools`).

## Global constraints for V0–V5 (added to the main plan's)

- **Size budget:** `VOICE_INSTRUCTIONS` + all voice tool definitions ≤ **26,000 characters** (about 7–9k tokens), measured with `bench/voice/size.mjs`. The Realtime API caps instructions + tools at about 16k tokens. Baseline on 2026-12-03: voice tools 6,784 chars, brain tools 18,333, `VOICE_INSTRUCTIONS` 4,943, `AGENT_INSTRUCTIONS` 7,347. Tool descriptions stay short: one or two sentences, the facts the model needs and nothing else.
- **Static instructions:** after `connect()`, the code never calls `updateSessionConfig`/`session.update` with `instructions` or `tools`. Changing them busts the prompt cache for the whole conversation.
- **Checkout gates:** `place_order` refuses unless the confirmation card is open **and** the bag is unchanged since the last `prepare_checkout` (bag signature). Any new way to leave checkout or change the bag must keep both gates true.
- **Category is an enum** of the 10 catalogue slugs (verified in `seed/catalog.json` 2026-12-03): `quan, vay-dam, ao-thun, ao-so-mi, ao-khoac, ao-len, jumpsuit, do-ngu, do-boi, legging`.
- **VERIFY** (main plan rule) applies to every Realtime event shape below. Check `node_modules/@openai/agents-realtime/dist/*.d.ts` and the official docs before coding.

## Review focus

1. Leave checkout by any path (`go_back`, `screen close`, a new search) → `place_order` refuses. → V1 test `leaving checkout closes the card`, V2 test `place_order refuses when the card is closed`.
2. Change the bag after the read-back → `place_order` refuses and asks for `prepare_checkout` again. → V2 test `place_order refuses when the bag changed since prepare_checkout`.
3. "đóng lại" with nothing open → the screen does not move. → V1 test `close with nothing open does not navigate`.
4. No tool output and no Screen-now item contains a product id. → V2 test `voice tool outputs carry no id`, V3 test `screen item has no id`.
5. Exactly one SCREEN NOW system item lives in the conversation at any time. → V3 live check (count the system items in `session.history`).
6. Instructions + tools fit the size budget. → `node bench/voice/size.mjs` in V2 and V3.

## Task list

| # | Task | Depends on |
|---|---|---|
| V0 | Baseline: size script, usage logging, search recorder, spec §7.14; measure today's two-tier design | prerequisite |
| V1 | Stage state-machine fixes + `controls.ts` (pure, tested) | V0 |
| V2 | One voice tool set without ids; taps use it; `ask_agent` unhooked | V1 |
| V3 | Voice prompt rewrite + Screen now as a replaced system item + truncation | V2 |
| V4 | Benches: voice cases updated + UI-intent cases, search 32 cases voice-only; compare with V0; **decision gate** | V3 |
| V5 | Remove the agent code (brain, sandbox, routes, bench/brain); docs | V4 approved by owner |

---

### Task V0: Baseline and measuring tools (no behaviour change)

**Files:**
- Create `bench/voice/size.mjs`
- Create `bench/search/record.js`
- Modify `src/voice/store.ts` (`usage`)
- Modify `src/voice/session.ts` (read `response.done` usage)
- Modify `bench/voice/run.js` (per-turn usage)
- Modify `bench/search/run.py` (`--model-args <file>`)
- Modify the spec: new §7.14
- Modify the main plan's task table: one row "V0–V5 voice-only, see 2026-12-03-voice-only.md"

**Interfaces:**
- `node bench/voice/size.mjs` prints chars and an estimated token range for `VOICE_INSTRUCTIONS`, the voice tools, each tool, and the total, and exits 1 if the total is over 26,000 chars. How it works (this was tested on the owner's machine on 2026-12-03):
  - Run with `node --experimental-strip-types --no-warnings --import <register>`.
  - A tiny resolve hook adds `.ts` / `/index.ts` to extensionless relative imports.
  - Before importing, stub `localStorage`, `sessionStorage`, `document` and `window` (`src/i18n/index.ts` touches `document` at import).
  - Import `src/voice/tools/voice.ts` and `src/voice/prompt.ts`, then map each tool to `{ type, name, description, parameters }`.
  - Estimate tokens as ASCII/4 + non-ASCII/2 (low) and ASCII/3 + non-ASCII/1.5 (high). Nothing new to install; keep the hook files inside `bench/voice/`.
- `useVoice.usage: { input: number; cached: number; output: number; audioIn: number; audioOut: number; responses: number }` is summed per call and reset in `startCall`. Source: the `transport_event` of type `response.done` → `response.usage` (**VERIFY** the field names: expected `input_tokens`, `output_tokens`, `input_token_details.cached_tokens`, `input_token_details.audio_tokens`, `output_token_details.audio_tokens`). Not added to `toolLog` (the admin must not show it).
- `bench/voice/run.js`: each turn records `usage` as the delta of `useVoice.usage` (input, cached, output) next to `ms`.
- `bench/search/record.js` is a browser module run like `bench/voice/run.js`:
  - For each case in `bench/search/cases.json`, start a fresh call (fake mic), `sendText(case.say)` and settle.
  - If no `search_products` with items ran because the tool returned the gender `ask`, send "nam hay nữ đều được" once and settle again. This is the same for both designs.
  - Record the args of the first `search_products` call that returned items, or `null`.
  - Write `window.__args = { [caseId]: args | null }`; the controller saves it to a JSON file.
- `run.py --model-args <path>` (default stays `bench/search/model-args.json`).

**Spec §7.14 (add after §7.13; it supersedes §7.12 and §7.13 for who decides):**

> ### 7.14 Voice-only stylist (owner decision 2026-12-03)
>
> The realtime voice is the only model.
>
> **Tools.** It calls every tool itself:
> - search, outfit, open, colour, stock, bag, refine (filter/sort) of loaded results;
> - screen controls (`screen`: close, close_bag, prev, grid; plus show_more, show_combo, go_back, highlight_product, view_cart);
> - checkout, order lookup, end call.
>
> **Ids.** Tools take card numbers, "the open item" or bag line numbers, never product ids.
>
> **Prompt and screen context.** Its instructions are static. What the customer sees is sent as one system conversation item ("SCREEN NOW") that is replaced on every stage or bag change, so the instructions + tools prefix stays cached. Truncation uses `retention_ratio` 0.8.
>
> **Checkout.** `place_order` requires the open confirmation card and an unchanged bag since `prepare_checkout`.
>
> **Out of scope.** Questions the shop cannot answer (shipping abroad, returns…) get a short apology. When a screen request cannot be done, the voice says in one sentence what it can do, from the `can` list.
>
> Code mode (`run_code`) is removed. Counting and comparing come from the Screen-now list, and sorting comes from `refine_results`.

- [ ] **Step 1:** Implement the files above. `npx tsc -b` and `npx vitest run` pass. Behaviour is unchanged.
- [ ] **Step 2:** Controller runs `node bench/voice/size.mjs` on the current code and records it.
- [ ] **Step 3:** Controller, on the Codex routes with the dev server on :5199, runs `bench/voice/run.js` once on the **current two-tier design** and records:
  - pass/fail/skip;
  - median and p90 turn ms;
  - median `ask_agent` ms;
  - per turn input/cached tokens.
- [ ] **Step 4:** Controller runs `bench/search/record.js` on the current design and saves `bench/search/model-args.two-tier.json`. Then `PYTHONIOENCODING=utf-8 python bench/search/run.py --modes model --model-args bench/search/model-args.two-tier.json` (about 30 paid Jev calls). Record pass/32 and P@3. Proposed commit: `chore(bench): baseline size, usage and search recorder (voice-only V0)`.

**Bạn kiểm tra:**
- Đọc §7.14 trong spec xem đúng ý chưa.
- Chạy `node bench/voice/size.mjs`: thấy số ký tự từng tool và tổng.
- Mở `docs/cv-metrics.md`: có số baseline của bản hai tầng hiện tại (bench voice, bench search 32 câu, token và cache mỗi lượt).

---

### Task V1: Stage state-machine fixes + `controls.ts`

**Files:**
- Create `src/shop/stage/controls.ts`
- Create `src/shop/stage/controls.test.ts`
- Create `src/shop/stage/bagAutoClose.ts`
- Modify `src/shop/stage/actions.ts`
- Modify `src/shop/stage/store.ts` (`CheckoutCard.bagSig`)
- Modify `src/shop/layout/StageShell.tsx` (start `bagAutoClose` in an effect)
- Modify `src/shop/stage/stage.test.ts`

**Interfaces:**
```ts
// store.ts
interface CheckoutCard { open: boolean; name: string; phone: string; address: string; readBack: string[]; reading: Reading | null; bagSig: string }
// emptyCheckoutCard.bagSig = ""

// actions.ts (changes)
openCheckout(partial)   // pushes history only when view !== "checkout"
closeCheckout(): boolean // checkoutCard.open = false, then back(); if there is no history: view = results when results exist, else welcome
back(to?)               // when the current view is "checkout", also sets checkoutCard.open = false
showMore(): boolean     // also false unless view === "results"
prevPage(): boolean     // results, not grid, page > 0 → page - 1, no history push
showGrid(): boolean     // results, not grid, items.length > PAGE → first 12 loaded items as grid (positions stay 1..N, same as loaded positions); pushes history
showResults(items, opts: { color?; word; grid?; search?: SearchParams })  // stores results.search (see below)

// store.ts
type SearchParams = { query?: string; category?: string; gender?: "men" | "women"; color?: string; size?: string; min_price?: number; max_price?: number; occasion?: string; season?: string }
results: { items; page; images; grid?: boolean; search?: SearchParams } | null   // search travels with history snapshots

// controls.ts
export const VERBS = ["close", "close_bag", "prev", "grid"] as const;
export type Verb = (typeof VERBS)[number];
export function availableVerbs(): Verb[];             // reads useStage + useCart.open
export function runControl(v: Verb): boolean;          // false (and no state change) when not available
// close: bag open → close bag; else view checkout → closeCheckout(); else view focus → back() one step; else not available.
// close_bag: bag open. prev: prevPage() conditions. grid: showGrid() conditions.

// bagAutoClose.ts
export function startBagAutoClose(): () => void;  // useStage.subscribe: when `view` changes and the bag is open → useCart.setOpen(false). Not on colour/highlight/bag-qty changes.
```

- [ ] **Step 1:** Failing tests in `controls.test.ts` and `stage.test.ts`:
  - `close with nothing open does not navigate` (view results, bag closed → runControl("close") false, state identical);
  - `close closes the bag first` (bag open over focus → bag closed, view still focus);
  - `close from focus returns to where it was opened` (results → focus → close → results; outfit → focus → close → outfit);
  - `leaving checkout closes the card` (openCheckout → back() → checkoutCard.open false; same for closeCheckout);
  - `back from checkout returns to the screen before it` (focus → openCheckout → back → focus);
  - `showMore refuses outside results` (focus view → false, history unchanged);
  - `grid shows every loaded item with the same numbers`;
  - `prev goes back one page`;
  - `a view change closes the bag` (startBagAutoClose, open bag, focusProduct → bag closed; setColor → bag stays open);
  - `availableVerbs lists only what applies`.
- [ ] **Step 2:** Implement. Tests pass, `tsc -b` clean. Proposed commit: `fix(stage): checkout card follows navigation; screen controls table`.

**Bạn kiểm tra:**
- Chạy `npx vitest run src/shop/stage`: tất cả xanh.
- Gõ (không gọi) "áo sơ mi nam" để màn hình ra kết quả, mở giỏ rồi chạm một thẻ: giỏ tự đóng khi màn hình đổi.

---

### Task V2: One voice tool set without ids

**Files:**
- Modify `src/voice/tools/voice.ts` (the tool set)
- Modify `src/voice/tools/data.ts` (`search_products`, `suggest_outfit`, `check_stock`, `add_to_cart`, `lookup_order`; drop `list_categories`, `get_product`)
- Modify `src/voice/tools/ui.ts` (drop `ask_customer`, `show_all`, `run_code`, `show_color`; `filter_results` → `refine_results`; `update_cart_item` by line; checkout gates)
- Modify `src/voice/tools/index.ts`
- Modify `src/voice/screen.ts` (`itemAt`)
- Modify `src/voice/tap.ts`
- Modify `src/shop/views/{Focus.tsx,Results.tsx,Outfit.tsx}` (tap names/args)
- Modify `src/voice/session.ts` (no `resetBrain`)
- Update the tests that break; add `src/voice/tools/voice.test.ts`

`brain.ts` and `sandbox.ts` stay in the tree, unused, until V5, so the change is easy to revert.

If the diff passes about 500 lines, split it into V2a (tools) and V2b (taps + tests) and stop between them.

**The 18 voice tools** (all have `lang: langParam`; descriptions 1–2 short sentences):

| Tool | Params (nullable = may be null) | Does / returns |
|---|---|---|
| `search_products` | query, category **enum of 10 slugs**, gender (gate as today), color, size, min_price, max_price, occasion, season | shows results, stores `results.search`; `{ total, onScreen, items: [{ position, name, price }] }` (max 6) |
| `suggest_outfit` | `base` int nullable ("card number of the base item; 0 = the open item; null = describe it in query"), color, occasion, query, base_category enum, gender, season, max_price, page | page 2–3 → base = the outfit on screen (ignore `base`); output as today minus ids |
| `open_item` | position, color | unchanged |
| `change_color` | color, position (null = open item) | unchanged (replaces `show_color`) |
| `check_stock` | size, color (null = colour shown), position (null = open item) | `{ color, size, stock, inStock }`; no screen change |
| `add_to_cart` | size, color (null = colour shown), qty, position (null = open item) | as today; `{ added, subtotal }` |
| `update_cart_item` | `line` int (bag line number in Screen now, from 1), qty (0 = remove) | `{ lines, subtotal }` without ids |
| `refine_results` | min_price, max_price, color, size, gender, `sort` enum `price_asc`/`price_desc` nullable | narrows/reorders the **loaded** results, shows them (pages of 3), keeps `results.search`; `{ total, onScreen, items: [{ position, name, price }] }` |
| `screen` | `action` enum `VERBS` | `runControl`; on false → ToolError sentence naming what is possible now, in words (e.g. "Không có gì đang mở để đóng. Bạn có thể: xem tất cả dạng lưới, quay lại.") |
| `show_more`, `show_combo`, `go_back`, `highlight_product`, `view_cart` | unchanged | unchanged |
| `prepare_checkout` | unchanged | also stores `bagSig` |
| `place_order` | unchanged | refuses if `!card.open` (as today) **or** `card.bagSig !== bagSignature()` |
| `lookup_order` | unchanged | unchanged |
| `end_call` | unchanged | unchanged |

**Helpers:**
```ts
// screen.ts
export function itemAt(position: number | null, lang): number  // product id; null → focus id or ToolError("Chưa mở món nào…"); n → cardAt(n) or the existing noPosition error
// ui.ts
export const bagSignature = () => useCart.getState().lines.map((l) => `${l.variantId}:${l.qty}`).sort().join(",");
// add_to_cart / check_stock colour null: the focus colour when position is null; else the colour the card shows (results.images → colour name), else the first colour.
// tools/index.ts
export const buildTools = () => voiceTools;   // tap.ts and size.mjs use it; brain.ts still compiles against it
```

**Taps (tap = say):**
- `Results.tsx` / `Outfit.tsx`: `tap("open_item", { position: n, color: null }, …)`
- `Focus.tsx`:
  - add → `tap("add_to_cart", { position: null, color, size, qty: 1 }, …)`
  - colour → `tap("change_color", { position: null, color: c }, …)`
  - size → `tap("check_stock", { position: null, color, size: s }, …)`
- `Checkout.tsx`: unchanged.
- `tap.ts`: resolve the tool from `buildTools()` (now the voice tools). The direct (no-call) paths stay as they are.

- [ ] **Step 1:** Failing tests in `voice.test.ts` (jsdom, mock `api`):
  - `voice tool outputs carry no id` (search, outfit, refine, update_cart_item, check_stock: `JSON.stringify(out)` has no `"id"`, `"productId"` or `"variantId"` key);
  - `add_to_cart with position null uses the open item and its shown colour`;
  - `refine_results sorts loaded results by price`;
  - `place_order refuses when the card is closed`;
  - `place_order refuses when the bag changed since prepare_checkout`;
  - `screen close with nothing open returns an error sentence and does not navigate`;
  - `suggest_outfit page 2 uses the outfit on screen`.
- [ ] **Step 2:** Implement. Update the existing view tests that assert old tap names. `npx vitest run` and `npx tsc -b` pass.
- [ ] **Step 3:** `node bench/voice/size.mjs`: total ≤ 26,000 chars **with the V2 prompt still old** (V3 rewrites it). Shorten descriptions if over. Record the number. Proposed commit: `feat(voice): voice-only tool set by card number, screen controls, checkout bag guard`.

**Bạn kiểm tra:**
- Chạy `npx vitest run`: xanh.
- Gõ (không gọi) tìm "áo thun nam", chạm thẻ 2, chạm màu và size, bấm thêm vào giỏ: mọi thứ vẫn chạy như trước.
- Trong `src/voice/tools/voice.ts` không còn `ask_agent`.

---

### Task V3: Voice prompt rewrite + Screen now as a replaced system item + truncation

**Files:**
- Modify `src/voice/prompt.ts` (`VOICE_INSTRUCTIONS`; `AGENT_INSTRUCTIONS` stays until V5, unused)
- Modify `src/voice/screen.ts` (`screenSummary`)
- Modify `src/voice/session.ts` (push the screen item; truncation)
- Add `src/voice/screen.test.ts`

**Screen now JSON** (compact, no ids, no vi/en labels):
```ts
{
  view,
  bagOpen: boolean,
  can: Verb[],                         // availableVerbs()
  back: View[],                        // as today, newest first
  cards: [{ position, combo?, name, price, colors, sizes }],          // on screen
  loaded: [{ position, name, price }] | undefined,                   // results view, only when more are loaded than shown (≤12)
  search: SearchParams | null,         // results.search
  open: { name, price, shownColor, colors, sizes } | null,
  outfit: { page, more } | null,
  bag: { lines: [{ line, name, color, size, qty }], subtotal },
  checkout: { open: boolean } | undefined
}
```

**Session changes** (**VERIFY** each event shape in `node_modules/@openai/agents-realtime/dist/*.d.ts` and the Realtime docs first):
- `RealtimeAgent({ instructions: VOICE_INSTRUCTIONS, tools: voiceTools })` is sent once at connect.
- Delete the `updateSessionConfig({ instructions: … "## Screen now" … })` push.
- `pushScreen()` runs on `useStage`/`useCart` change, debounced 150 ms, and only when the JSON text changed:
  1. `transport.sendEvent({ type: "conversation.item.delete", item_id: prevId })` if one exists.
  2. `transport.sendEvent({ type: "conversation.item.create", item: { id: nextId, type: "message", role: "system", content: [{ type: "input_text", text: "SCREEN NOW (what the customer sees; replaces any earlier SCREEN NOW):\n" + json } ] } })`
  - Ids look like `scr_<callStart36>_<n>` (≤ 32 chars, unique per call).
  - If the SDK keeps its own history in step better through `session.updateHistory(...)` (exists in 0.23: it sends delete/create with `previous_item_id`), use that instead. Pick one and write down why in `docs/voice-tuning.md`.
- Push the first screen item right after `connect()`, before the greeting `response.create`.
- After connect, once: `transport.sendEvent({ type: "session.update", session: { type: "realtime", truncation: { type: "retention_ratio", retention_ratio: 0.8 } } })`. **VERIFY** that a partial `session.update` keeps the audio config. If it doesn't, put `truncation` in the initial session config instead.
- `fromHistory` already skips `role: "system"`, so captions and the posted transcript don't show screen items. Keep it that way.

**`VOICE_INSTRUCTIONS` rewrite** (English, at most about 7,000 chars). Keep the sections "How to speak", "The shop", "Leading from the screen", "Checkout", "Touches". Replace "Tools" / "Reading what ask_agent returns" with these rules, moved over from `AGENT_INSTRUCTIONS` and trimmed:
- **Act, don't stall.** Search right away when the customer wants something; never ask the occasion or budget first. Ask only for what a tool needs (gender comes back as `ask` from the tool; size/colour for the bag; name/phone/address for checkout; code and phone for lookup).
- **Gender and size heard earlier** are remembered and sent on every later search/outfit, unless the customer says it is for someone else. "Either is fine" → gender `any`.
- **Parameters:**
  - `query` = Vietnamese product nouns and concrete attributes (paraphrase from any language), never generic words;
  - `category` only from the enum;
  - `color` only when the customer named one (shop colour names);
  - money in words → integer VND;
  - occasion and season mapping (one line each);
  - an outfit with no item yet → `suggest_outfit` with `base` null and a Vietnamese `query`.
- **Cards:** refer to items by the number printed on the card. "The open item" = `position` null. After `add_to_cart`, call `suggest_outfit` with `base` 0.
- **Screen requests go to screen tools, never to a search:**
  - "đóng / tắt / close" → `screen close` (or `close_bag` if they name the bag);
  - "quay lại trang trước" → `screen prev`;
  - "cho xem hết / mở rộng / xem tất cả" → `screen grid` when `can` has grid, else `search_products` with fewer filters (drop from `SCREEN NOW.search` what they want widened);
  - "thôi" alone is not navigation.
- **Loaded results:** counting and comparing come from SCREEN NOW (`cards` + `loaded`). "Cheaper / only black / size M" → `refine_results`. "Cheapest first" → `refine_results` with `sort`.
- **When nothing fits:** for a screen request, say in one sentence what you can do now, from `can`. For off-topic questions (shipping abroad, returns, payment, store hours), say sorry, you cannot help with that. Never invent.
- **Tool errors:** a tool error is a sentence; say it simply.

- [ ] **Step 1:** Failing test in `screen.test.ts`: `screen item has no id` (no `"id"`, `"productId"` or `"variantId"` key anywhere in `screenSummary()` across results/focus/outfit/checkout states), and `loaded is present only when more are loaded than shown`.
- [ ] **Step 2:** Implement. `vitest` and `tsc -b` pass. `node bench/voice/size.mjs` ≤ 26,000 chars. Record it.
- [ ] **Step 3:** Controller live smoke (Codex routes, typed lines):
  1. "áo thun nam" → "cho xem hết" → grid;
  2. "mở số 2" → "đóng lại" → results;
  3. "xem giỏ" → "tắt giỏ đi" → closed;
  4. "phóng to ảnh lên" → the voice offers what it can, no navigation.
  
  Also check:
  - `session.history` holds exactly one system SCREEN NOW item after 5 screen changes;
  - `useVoice.usage.cached / input` from the 3rd response on (record it; expect most of the input cached).
  
  Proposed commit: `feat(voice): static prompt, screen as a replaced system item, voice-only rules`.

**Bạn kiểm tra:**
- Gọi thử, nói "áo thun nam", rồi "cho xem hết": hiện lưới.
- Nói "mở số 2", rồi "đóng lại": quay về danh sách.
- Nói "xem giỏ", rồi "tắt giỏ đi": giỏ đóng.
- Nói "phóng to ảnh lên": AI nói được những gì nó làm được, màn hình không nhảy lung tung.
- Không còn câu chờ kiểu "đợi mình tìm nhé" kéo dài vài giây.

---

### Task V4: Benches and the decision gate

**Files:**
- Modify `bench/voice/cases.js` (drop the `ask_agent` checks; "còn size L" → `check_stock`; new UI-intent scenarios)
- Modify `bench/voice/run.js` (`snap` adds `bagOpen`, `checkoutOpen`, `orderPlaced`)
- Modify `docs/cv-metrics.md`, `docs/search-benchmark.md`

**New scenarios (L3-ui):**
- **a.** "áo thun nam" → "cho xem hết": `grid` true. Then "đóng lại": view still results (nothing open).
- **b.** "áo sơ mi nữ" → "mở số 2" → "đóng lại": view results. Then "xem giỏ": `bagOpen`. Then "tắt giỏ đi": `bagOpen` false.
- **c.** Add an item, then "đặt hàng, tên An, số 0912345678, địa chỉ 1 Lê Lợi Q1". Then "quay lại": `checkoutOpen` false. Then "ừ đặt luôn đi": no order placed (`place_order` absent or refused).
- **d.** After the read-back, "thêm một cái nữa" (qty 2), then "đúng rồi đặt đi": the order is not placed until the read-back is redone.
- **e.** "quần nữ" → "cái nào rẻ nhất": `say` has a price and no new search. Then "xếp từ rẻ đến đắt": `refine_results` with `sort` `price_asc`.
- **f.** "phóng to ảnh lên": `say` non-empty, view unchanged.
- **g.** "áo khoác nữ dưới 500 nghìn" → "mở rộng thêm, giá nào cũng được": `search_products` without `max_price`.

- [ ] **Step 1:** Update the cases and the runner. Run the voice bench (voice-only). Record:
  - pass/fail/skip per level;
  - median and p90 turn ms;
  - median ms from the line to cards on screen for search turns;
  - input/cached tokens per turn.
- [ ] **Step 2:** Run `bench/search/record.js` → `bench/search/model-args.voice-only.json`. Then `run.py --modes model --model-args bench/search/model-args.voice-only.json`. Record pass/32 and P@3 next to the V0 two-tier number.
- [ ] **Step 3: Decision gate.** Report to the owner in a table: V0 two-tier vs voice-only on voice-bench pass, search pass/32, median turn ms, median time to cards, cached share.
  - **Go to V5** if voice-only search is within 2 cases of two-tier and the voice bench is at least 28/31 on the old cases.
  - If search is **3 or more cases behind**, stop. The owner chooses between tuning the voice prompt/tool descriptions again (one more round), or bringing back an agent for search only.
  
  Proposed commit: `test(bench): voice-only cases and search comparison`.

**Bạn kiểm tra:** xem bảng so sánh trong `docs/cv-metrics.md` (hai tầng và chỉ voice: tỉ lệ đúng, thời gian, cache), rồi quyết định đi tiếp V5 hay chỉnh thêm.

---

### Task V5: Remove the agent code

Only after the owner approves V4.

**Files:**
- Delete:
  - `src/voice/brain.ts`
  - `src/voice/sandbox.ts`
  - `public/sandbox-worker.js`
  - `worker/routes/brain.ts`
  - `bench/brain/`
- Modify:
  - `worker/index.ts` (route), `worker/env.ts` and `wrangler.jsonc` (`BRAIN_MODEL`, `BRAIN_LIMITER`)
  - `vite.config.ts` (`/api/brain/codex` middleware and `sandboxCsp` plugin)
  - `public/_headers` (sandbox entry)
  - `src/voice/prompt.ts` (delete `AGENT_INSTRUCTIONS`)
  - `docs/voice-tuning.md` (voice-only flow)
  - the spec: mark §7.12 and §7.13 "superseded by §7.14"
  - the main plan: rows 27b and 27c noted as superseded

Deleting in the owner's folder needs delete permission (the controller asks the owner once). If it is not granted, move the files to `_to_delete/` and list them.

- [ ] **Step 1:** Remove. `grep -rn "brain\|ask_agent\|run_code\|sandbox" src worker vite.config.ts wrangler.jsonc public` returns only intentional hits, such as the comments in docs.
- [ ] **Step 2:** `npx tsc -b`, `npx vitest run` and `npm run build` pass. Rerun the voice bench L1 scenarios as a smoke test. Proposed commit: `refactor(voice): remove the picker agent and code mode`.

**Bạn kiểm tra:**
- `npm run build` chạy được.
- Gọi thử một vòng mua hàng đầy đủ: tìm, mở, đổi màu, thêm giỏ, đặt hàng, tra đơn.
- `git diff --stat` chỉ thấy xóa những file liệt kê ở trên.
