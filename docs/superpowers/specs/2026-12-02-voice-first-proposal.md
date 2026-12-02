# Voice-first proposal: "Sợi chỉ" (The Thread)

Status: approved by the owner on 2026-12-02 ("Duyệt, sửa spec") and applied. **Superseded** by spec §7.10, the plan (Tasks 9–17, 25–30, 29b) and `docs/design-system.md`; where they differ, they win. Kept as the design record.
Prototype: `docs/prototypes/voice-first/index.html` (about 1,100 lines, no dependencies, uses photos from `public/products/`; open it with a static server from the repo root, e.g. `python -m http.server` then `/docs/prototypes/voice-first/`). Revised the same day after owner feedback.

## 1. The direction (one page), v3 2026-12-02 after owner feedback (v2: "more colourful, no demo toolbar"; v3: "remove the tool panel", "keep one background colour, easy on the eyes")

**Idea.** A conversation is a ball of yarn. Your thread is warm white; the stylist's threads are dyed in the colours of whatever you are talking about. That ball is the whole interface. Everything the stylist shows is pulled out of the ball on a dyed thread and goes back into it when it is no longer needed. The set around it is **one calm seamless paper for the whole visit**: lilac mist `#ECE9F2` fading to `#F3F1F8` at the floor, with a soft floor light. It never changes, so nothing flashes and the eyes rest; all the colour lives in the ball, the garment-dyed threads, the numbered tags, the giant type and the success moment. The words you asked for are printed huge on the paper in one shade darker (`#E2DDEC`, decorative), and only fade when they change ("Sơ mi trắng", "Size L?", "Màu đen", "Đi làm", "Đặt hàng", "Cảm ơn!"). Product photos are never tinted: they sit on the paper as white-bordered prints.

**The ball** (Canvas 2D, no dependencies): 72 great-circle strands drawn in 4 depth buckets: back threads, then a lit core (deep scene colour with an off-centre light), then front threads, then a specular highlight, over a coloured halo and a tinted contact shadow on the paper. It winds itself from one thread on first load. **The dye is real data:** the stylist's six thread colours are the `color_hex` of the variants on screen (results: trắng #FFFFFF, xanh jeans #7DA3CC, xanh nhạt #A9C7E8, đen #111111; outfit: xanh jeans, đen, navy #1F2A44) plus brand dyes, and they re-dye smoothly (about 1 s) when the scene changes. When you speak, your white threads ripple and the halo warms; when the stylist speaks, the dyed threads ripple and the halo brightens. Thinking: faster spin, slight tightening, pulsing glow. Success: the ball blooms. The state is also always written as text under the subtitles.

**Why this background.** Lilac mist is light (relative luminance 0.83) but not white, so there is no glare over a long session and the white-bordered prints still read as objects; it is low-saturation and slightly cool, so the warm dyes of the ball (coral, saffron, pink) and the cobalt/Klein accents stand out without the page itself competing. It also avoids the warm-cream look that reads as generated, and the old flat studio grey the owner found austere.

**Contrast on the one background** (node WCAG script, 2026-12-02; worst case is text over the giant word tint `#E2DDEC`): ink `#1D1B1A` 14.3 (12.9 on the word), muted `#5E5A57` 5.69 (5.13) in the tokens (the prototype used a darker `#3F3A37`, 9.4), stylist subtitles Klein `#002FA7` 8.9 (8.0). Number tags: ink on coral 5.6, white on cobalt 5.2, ink on saffron 9.6. Low-stock amber `#8A5A00` only on white chips. "Đã đặt hàng" green `#18703D` and the Klein order code on the mist both pass.

**The ball re-dyes per scene** (paper does not): welcome = brand dyes (coral, saffron, hot pink, teal, cobalt, violet); results = the 3 shirts' colours; focus = the product's colours; black chosen = black + saffron/coral; outfit = partner garment colours; checkout = cart colours; success = full spectrum plus bloom and a burst of six dyed threads from the ball to the order code.

**Choreography.** Results: the ball docks; at most **3** prints fly out of it in a 3D arc (rotateY ±70°, slight overshoot, land with a small tilt, 150 ms stagger), each pulled by a thread in the colour of its number tag (coral 1, cobalt 2, saffron 3; tag text ink or white, all AA). "Cái thứ hai": card 2 gets an outline in its tag colour, the prints shrink to a contact strip (FLIP), card 2's photo zooms into a focus panel (name in 62%-width Archivo 800, price, material/fit, round colour chips, size chips with stock; the asked size ringed in the stylist colour). Colour change: the photo crossfades, the giant word fades to "Màu đen" and the ball re-dyes toward black. Add to bag: the photo arcs into the bag, which bumps; the count tag is coral. Outfit: everything goes back into the ball, the base item and 3 partners come out on threads; partner 1 carries "Stylist gợi ý"; reasons sit in white bubbles in Klein. Checkout: a white hang tag on pink; while the stylist reads back, the section being read is highlighted butter-yellow with a Klein bar (items, total, name, phone, address, then the confirm button). Success: the tag dissolves into a huge Klein-blue `CM-7KQ2ZD` under a green "Đã đặt hàng", six dyed threads shoot from the ball to the code and the ball blooms.

**Tool log: not on the shopper's screen.** The owner removed the "Stylist đang làm" panel. Every tool call is still logged in data (`{name, args, result, ok, ms, at}`) and posted with the call, so the admin call detail shows it next to the transcript; that is where a recruiter sees "what the AI did". In the prototype a hidden presenter key `` ` `` opens a debug list; shoppers never see it.

**How you drive it (no demo toolbar).** Landing: the ball, "Bạn muốn mặc gì hôm nay?" and two pills: **Bắt đầu nói** (asks for the mic) and **Xem demo tự chạy** (the no-mic replay, Task 29b). During a call every listening moment shows one white **suggestion chip** above the subtitles ("Nói hoặc chạm: “…”"): say it, tap it, or type in the typed line. Tapping a card, a colour, a size, an outfit item or "Đúng rồi, đặt hàng" does the same (tap = say). With a real mic, a small voice-activity detector turns your speech into the next turn and cuts the stylist off the moment you start talking (barge-in). Mic denied: the typed line opens by itself. Hidden presenter keys only: → next beat, P play/pause autoplay, R restart, `` ` `` debug tool log, T type. Reduced motion follows the OS; `?motion=reduce` forces it for testing.

**Hard requirements.** Typed line = `session.sendMessage(text)` in production (present in the installed `@openai/agents-realtime` 0.23.0). Numbers only from tool results. Reduced motion: the giant word only fades, no flight, threads or FLIP, the ball frozen and redrawn about 8 fps with voice shown only as glow; same steps and information. Keyboard and screen reader: native buttons and labelled inputs, a focus ring in the scene's text colour, a polite live region for what appears and for each full sentence (the animated subtitles are `aria-hidden`). 375 and 1440 px checked. No new npm dependencies; movement is transform/opacity only; the background never animates. The admin stays conventional.

**Type.** Archivo as a variable font (wdth 62–125, wght 100–900, Vietnamese subset from Google Fonts) used expressively: 62%-width 800 for the headline and product names, 62%-width 900 for the giant set words and the order code, 75%-width 800 for prices and tags. Be Vietnam Pro 400/500 for body and subtitles (23 px desktop, 16.5 px phone). Pills for controls; prints and the tag keep their own shapes.

## 2. Spec changes (applied 2026-12-02; the spec text is authoritative)

- **§1 Intent**
  - − "Build a fashion store website that looks and works like a real shop, where a customer can do the whole purchase **by voice**"
  - + "Build a voice-first fashion store: the screen is a single stage controlled by the conversation. Products, sizes, outfit, cart, the checkout read-back and the order appear only when the customer asks, and leave when they are no longer needed. The catalogue, stock, orders and admin are real, so the owner can later sell on it."
- **§2 Goals, feature 1**
  - + "The stage starts empty except for the orb. `search_products` shows at most 3 numbered cards; 'cái thứ hai' focuses card 2 (colour, sizes with stock); 'màu đen thì sao' swaps the photo; adding to the bag flies the item into the bag; the checkout card appears and is read back section by section before 'đúng rồi, đặt đi'."
- **§2 Goals, feature 3**
  - + "The orb is a yarn ball: the customer's thread is warm white, the stylist's threads are dyed in the colours of the garments on stage; each reacts to its own voice; subtitles show the live transcript one sentence at a time." (v3 wording, as applied)
- **§2 Goals, feature 5**
  - − '"What the AI is doing" panel. Shows tool calls live … It can be toggled.'
  - + '"What the AI did" log, admin only. Every tool call is recorded (`name, args, result, ok, ms`) and shown in the admin call detail next to the transcript. The shopper's screen has no tool panel; every price, stock and total the shopper sees still comes from a tool result.'
- **§2 Goals, new feature 7**
  - + "Same flow without a voice: a typed line (`session.sendMessage`) and tap-to-say on every visible control; a 'Watch the demo' replay for visitors without a mic."
- **§2 Shop scope, Storefront line**
  - − "home, category listing with filters/sort, search, product detail (gallery…), cart drawer and page, checkout (COD), order success page, order lookup by code and phone."
  - + "one stage at `/` with views: welcome, results (≤ 3 + 'xem thêm'), product focus (colours, sizes with stock), outfit, bag sheet, checkout read-back card (editable, COD), order success, order lookup (also at `/order/:code`). No category pages, filter sidebar or pagination."
- **§3 Non-goals** + "A conventional browse UI (category pages, filter sidebar, pagination, mouse-only checkout page)."
- **§7.3 Tools table**
  - `search_products`: "shows results (max 6)" → "returns up to 6 with positions; shows positions 1–3 on the stage and the count of the rest; each card shows the image of the colour that matched the filter" (finding: today `ProductSummary.image` is the first colour, e.g. 686564 comes back black for a `color: trắng` search).
  - `get_product`: "opens product detail panel" → "focuses that product on the stage".
  - `view_cart`: + "opens the bag sheet".
  - `prepare_checkout`: "opens the editable order-confirmation card" → unchanged wording + "the card highlights the section being read back".
  - + `show_more()` | UI | shows positions 4–6 of the last search.
  - + `lookup_order(code, phone)` | data+UI | `GET /api/orders/:code?phone=`; shows status card; never reveals an order without the matching phone.
  - Count: 12 → 14 tools.
  - + bullet: "UI controls call the same tool functions through `logged()` and send the model a short note of what was tapped (tap = say). Typed input uses `session.sendMessage(text)`. Mute uses `session.mute()`."
  - Persona bullet + "Read back in a fixed order: items, total, name, phone, address, then ask."
  - Wrapper bullet: "writes … to the tool log (feature 5)" stays; the log is kept in the voice store and sent on hang-up only (no live panel).
- **§7.5** "the UI must show a friendly 'voice demo is paused' message" → + "and offer 'Watch the demo' (scripted lines replayed against the real API, no OpenAI) and a typed search that calls `search_products({ q })` directly."
- **§8 Left to the builder** − "Visual style (decided in the design-system task with ui-ux-pro-max)" → + "Visual style: 'Sợi chỉ' (docs/design-system.md)."
- **§10 Acceptance**
  - + step 0: "Cold load on a laptop: within 5 s a first-time visitor sees what to do (talk or watch) without reading more than one sentence."
  - step 1: "Click call" → "Tap the orb or 'Bắt đầu nói'".
  - step 2: "tool panel shows `search_products` with `max_price: 500000`" → "the orb docks and 3 cards come out of it; the admin call detail later shows `search_products` with `max_price: 500000`".
  - step 6: "tool panel shows `suggest_outfit`" → "the outfit appears; the admin log shows `suggest_outfit`".
  - step 6a: "tool panel shows `search_products` with `season`" → "the admin log shows …".
  - step 6: "cart badge animates" → "the item flies into the bag and the subtotal updates".
  - step 7: + "each section is highlighted while it is read back; the confirm button is visible before the customer says yes".
  - + step 9: "Deny the mic → the typed line opens and the same order can be placed by typing and tapping."
  - + step 10: "With reduced motion on, the same script completes with fades only."

## 3. Plan task changes

Summary at approval time; the plan text is authoritative. Later changes there: the dye, tag and motion tokens moved to Task 9; `show_more` replaces cards 1–3 (never more than 3 on screen); the fly-into-bag animation and all stage choreography live in Task 15; Task 29 is the read-back highlight only; the orb and captions read `useVoice.levels` / `useVoice.caption` so the replay drives them too; the Task 27 spike button sits on `/`.

| Task | Verdict | One line |
|---|---|---|
| 9 Design tokens + base controls | keep | Tokens, fonts, focus ring, reduced-motion rule, Button/Input/Select/Badge (+Field) and tests stay; add thread + motion tokens in Task 10. |
| 10 Commerce components | change | `ProductCard` (print frame, coloured number tag, `aria-current` outline, colour crossfade), `SizeStock` chips, `ColorChips`, `Price`; add the mist background, dye, tag and motion tokens to `tokens.css` and the Sợi chỉ section to `design-system.md`. |
| 11 Overlays + /styleguide | change | Drop Drawer/Dialog/Toast/Skeleton/EmptyState; build `src/stage/motion.ts` (`appear`, `vanish`, `flip`, `zoomFrom`, `thread`, reduced-motion branch) and `/styleguide` showing every stage view and orb state. |
| 11b i18n | keep | Unchanged; subtitles follow the spoken language. |
| 12 Client API + stores | change | `useDisplay` → `useStage` (`view`, `results`, `more`, `focus{product,color,askedSize}`, `outfit`, `checkoutCard`, `order`); `useCart` keeps `open` for the bag sheet. |
| 13 Shop layout + home | change | Stage shell on one background: top bar (wordmark, VI/EN, bag), stage, dock (orb slot, subtitles, suggestion chip, type, end); welcome view. No tool-panel slot. |
| 14 Listing + search | drop | No listing; results view moves to Task 15. |
| 15 Product page | change | Results view (≤ 3 cards out of the orb + "xem thêm") and focus view (strip FLIP, photo zoom, colours, sizes/stock). |
| 16 Cart + checkout | change | Bag sheet + checkout read-back card (editable, section highlight, confirm = spoken yes); server rules unchanged. |
| 17 Order success + lookup | change | Success label + lookup card views; `/order/:code` deep link opens lookup. |
| 18–24 | keep | API and admin unchanged (admin stays conventional). |
| 25 Voice core: data tools | change | `search_products` shows 3 + count and picks the matching colour image; add `lookup_order`. |
| 26 Voice core: UI tools + prompt | change | Add `show_more`; tap = say bridge; fixed read-back order in the prompt; `buildTools()` returns 14. |
| 27 Session wiring + spike | change | Expose `sendText` (`sendMessage`), `mute`; **VERIFY** in the spike: speech-started event for the instant barge-in visual, transcript delta events to drive read-back highlighting. |
| 28 Voice UI: orb, dock | change | Canvas yarn-ball orb with the state table above, subtitles, dock, mic-denied → typed line, paused → watch demo + typed search. |
| 29 Voice UI: checkout card + log | change | Drop `ToolPanel` and its shortcut from the shop; keep `useVoice.toolLog` and send it on hang-up (admin Task 23 shows it); threads from the orb, giant-word fades, read-back highlight; "listing sync" removed (no listing). |
| 29b Watch-the-demo replay (new) | add | Scripted lines replayed against the real API with subtitles, no OpenAI; used without a mic and when voice is paused. |
| 30 Deploy + demo script | change | Demo script adds the cold-landing, typed and reduced-motion checks; video starts on the winding orb. |

Net: one task dropped (14), one added (29b); 10/11/12/13/15/16/17 change content but stay about the same size (~200–400 lines each).

## 4. Risks and how the design handles them

1. **Recruiter has no mic, is in a quiet office, or the OpenAI cap is hit.** "Xem demo tự chạy" is on the first screen and works with no mic and no OpenAI (replay against the real API); the typed line is one tap away; mic denial opens it automatically. Paused voice falls back to a typed search that hits the API directly.
2. **Voice latency (start ≤ 1.5 s, barge-in ≤ 300 ms).** The winding/connecting state makes the wait visibly alive; the stage changes when a tool resolves, not after the AI finishes talking, so the screen leads the voice. Barge-in visual flips on the speech-started event, not on the AI stopping (VERIFY event name in Task 27). Optional: mint the client secret on `pointerdown` on the orb.
3. **Demo reliability (model skips a tool, mishears "cái thứ hai", read-back drifts).** Tap = say on every control lets the presenter always move forward; `place_order` still refuses unless the card is open and valid and the customer said yes; if transcript sync fails, the whole card is highlighted instead of one section.
4. **Accessibility of a voice-first UI.** Live region for everything that appears, buttons for everything, typed line, text state label, reduced-motion path; these are in the prototype, not promises.
5. **Performance on weaker machines.** Measured 2026-12-02 in headless Chrome 158 on the owner's PC (AMD Radeon integrated GPU, D3D11, 1.5x device scale) with a dependency-free CDP script: 120 fps (the display cadence), worst frame 9 to 10 ms, in every phase of the v2 build (landing, greeting, cards flying out, docked speaking, focus with a full-screen backdrop roll); v3 removes the backdrop roll, so it only does less work, at both 1440x900 and 375x812. Main-thread work per frame: median 1.1 ms, p95 1.6 ms. The Claude browser pane could not be used for fps this time: even a blank page with one animating canvas ran at 4.5 fps there, so its compositor was throttled. Not yet measured on a real mid-range laptop with a visible window; Task 28 must do that, and can drop to 56 strands / 64 segments or a 1x backing store if needed.
6. **No browse for casual visitors / SEO.** Accepted for a CV demo; "xem thêm", typed search and `/order/:code` cover the needs we have.
7. **Mobile Safari.** Mic needs HTTPS and a user gesture; the `AudioContext` for levels is created inside the tap. Checked only in Chromium so far.

## 5. What stays from Task 9 (uncommitted files)

All the code and most tokens: `src/design/tokens.css` (ink, paper, Klein (the stylist colour: subtitles, badge, asked size, order code), status colours, type scale, shadows, durations, focus ring, global reduced-motion rule), `src/design/components/{Button,Input,Select,Badge,Field}.tsx`, `cx.ts`, `index.ts`, `base.test.tsx`, the Google Fonts link in `index.html`. They serve the checkout card fields, the typed line, and the whole admin. What changes after approval: the studio grey stops being the page colour (it stays only inside the product photos); new tokens for the one lilac-mist background (`#ECE9F2`/`#F3F1F8`, word tint `#E2DDEC`), the brand dyes and the number-tag pairs; the Google Fonts link widens to Archivo `wdth,wght@62..125,100..900`; `photo-tile` becomes the white-bordered print; the "round = call button only" rule becomes "pills for controls, the ball is the one ambient animation". `docs/design-system.md` gets the background rationale, the ball and dye description, motion durations (word fade 300/700, flight 900 + 150 stagger, vanish 480, flip 560, zoom 680, threads 520/460) and "mono only for tool-call code". Applied on 2026-12-02 in Task 9 (tokens, design-system, font link); the dye, tag and motion tokens went into Task 9, not Task 10.

## 6. Prototype facts (for checking)

- Data is real, read from the local Worker on 2026-12-02: `GET /api/products?category=ao-so-mi&gender=men&color=trắng&occasion=di-lam&max_price=500000` gives 6 items, top 3 = 686564 (479k), 656609 (479k), 443078 (329k); 656609 stock trắng S1 M10 L10 XL1, đen S4 M7 L19 XL2; `GET /api/products/656609/outfit?color=đen&occasion=di-lam` gives 714026 quần tây slim có ly (xanh jeans, 319k, "Khách hay mua cùng nhau"), 241602 blazer (đen, 569k, same reason), 570241 quần lanh (xanh navy, 689k, "Hợp đi làm cùng …"). Ball dye colours are the `variants.color_hex` values of those products. Order 479k + 319k = 798k, free shipping. Code `CM-7KQ2ZD` is a fixed example (valid alphabet), not created in the DB.
- No visible prototype controls. Drive it like a user: "Bắt đầu nói" (real mic if granted; otherwise the typed line opens), the suggestion chip, the typed line, or tapping cards, colour, size, outfit item, confirm. "Xem demo tự chạy" plays the whole script. Hidden presenter keys: →, P, R, `` ` `` (debug tool log), T. No tool panel and no background changes in the shopper UI. `?motion=reduce` forces the calm path. The `` ` `` debug tool list is prototype-only; the product shows no tool log in the shop (plan Tasks 13, 29).
- Checked in the Claude browser pane at 1440x900 and 375x812: the whole flow driven by taps and the suggestion chip with the mic blocked (the fallback path) to `CM-7KQ2ZD` (10 tool calls); autoplay with `?motion=reduce` to `CM-7KQ2ZD` with no threads drawn; v3 rerun of the whole tap-driven flow at 1440 and 375 with the tool log hidden (10 calls logged in data, `` ` `` shows and hides the debug list); EN toggle; no horizontal overflow at 375 in any step; console empty. The real-mic voice detector was not exercised (the pane blocks the mic).
