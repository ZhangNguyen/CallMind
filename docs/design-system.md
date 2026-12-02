# CallMind design system: "Sợi chỉ"

Owner decision 2026-12-02 (spec §7.10). Tokens live in `src/design/tokens.css` (Tailwind v4 `@theme`, no config file). Controls live in `src/design/`. Light theme only.

## Direction: a voice-first stage with one calm background

The shop is a single stage controlled by the conversation. At rest there is only a yarn-ball orb and one sentence ("Bạn muốn mặc gì hôm nay?"). The conversation is the ball: the customer's thread is warm white, the stylist's threads are dyed in the colours of the garments on stage (`variants.color_hex`) plus brand dyes. Everything the stylist shows comes out of the ball on a thread (at most 3 cards per turn) and goes back into it when it is no longer needed.

**One background for the whole visit:** lilac mist `#ECE9F2` fading to `#F3F1F8` at the bottom. It never changes or animates, so a long session stays easy on the eyes and nothing flashes. It is light but not white (no glare, and the white-bordered prints still read as objects), low in saturation and slightly cool, so the warm dyes and the Klein blue stand out. The colour lives in the ball, the numbered tags, the giant type and the success moment; the background stays quiet.

**Klein blue `#002FA7` is the stylist's colour:** its subtitles, the "Stylist gợi ý" badge, the size it pointed at, the order code. Primary buttons are ink, not blue. Status colours (success, warning, danger) carry text, never colour alone.

**The tool log is not part of the shopper UI.** It is stored with the call and shown in the admin call detail (spec §2 feature 5). The admin is a conventional UI built from the same controls.

Rejected on the way (owner review, three prototype rounds): the flat studio-grey storefront (too austere), coloured per-scene backdrops (tiring), a visible tool panel (noise for shoppers); also the `ui-ux-pro-max` fashion rows (glass, gold, Playfair/Cormorant) and warm cream.

## Palette

Contrast ratios are WCAG 2.x, relative-luminance formula (node script, 2026-12-02). "Mist" is the page; "word" is the giant set word drawn behind content, the worst case for text that overlaps it.

| Token | Hex | Role | Contrast |
|---|---|---|---|
| `mist` / `mist-floor` | `#ECE9F2` / `#F3F1F8` | page background (top / bottom) | ink 14.30 / 15.32 |
| `mist-word` | `#E2DDEC` | giant set word, hover fill (decorative) | ink 12.90, muted 5.13, accent 8.04 |
| `paper` | `#FFFFFF` | sheets, inputs, print frames | ink 17.16, muted 6.83 |
| `ink` | `#1D1B1A` | text, primary button fill, focus ring | paper on ink 17.16 |
| `ink-hover` | `#3A3633` | primary hover | paper on it 11.96 |
| `muted` | `#5E5A57` | secondary text, hints | 5.69 mist, 5.13 word, 6.83 paper |
| `line` | `#D9D4E3` | decorative dividers | n/a |
| `line-strong` | `#76716D` | input and secondary-button borders | 4.02 mist, 4.82 paper (UI needs 3) |
| `neutral-soft` | `#E2DDEC` | neutral badge, hover fill | ink 12.90 |
| `accent` | `#002FA7` | the stylist only | 8.91 mist, 8.04 word, 10.69 paper, white on it 10.69 |
| `accent-hover` / `accent-soft` | `#002590` / `#E4E8F8` | hover / stylist badge fill | accent on soft 8.75 |
| `tag-1` / `on-tag-1` | `#FF5A4E` / ink | number tag 1 | 5.58 |
| `tag-2` / `on-tag-2` | `#2F5BFF` / white | number tag 2 | 5.17 |
| `tag-3` / `on-tag-3` | `#FFB321` / ink | number tag 3 | 9.58 |
| `dye-*` | coral `#FF5A4E`, saffron `#FFB321`, pink `#FF4FA3`, teal `#00B3A4`, cobalt `#2F5BFF`, violet `#7B4DFF` | orb threads, threads to cards (decorative) | n/a |
| `reading` | `#FFF0B8` | checkout section being read back (with an accent bar) | ink 17+ |
| `success` / soft / ink | `#18703D` / `#E4F4EA` / `#14612F` | in stock, "Đã đặt hàng" | 5.11 mist, 6.13 paper; ink on soft 6.63 |
| `warning` / soft / ink | `#8A5A00` / `#FFF3D4` / `#6E4700` | low stock | 4.94 mist, 5.93 paper; ink on soft 7.42 |
| `danger` / soft / ink | `#B42318` / `#FDE8E6` / `#9A1C12` | errors, sold out | 5.48 mist, 6.57 paper; ink on soft 7.01 |

Every text pair clears 4.5:1 on mist and paper; every control boundary clears 3:1. Status colours are used on mist, paper or their soft fills only: warning text on the word tint would be 4.46, so the giant word sits behind the stage, never behind status text (it is pale and `aria-hidden`). Product photos are never tinted, blended or recoloured.

## Fonts

- Display: **Archivo** variable (`wdth 62–125`, `wght 100–900`), `font-display`. Roles: headline and product names in focus at 62% width, weight 800; giant set word and the order code at 62% width, 900; prices, number tags and the wordmark at 75% width, 800. A condensed grotesk is the voice of garment labels and campaign type and fits long Vietnamese names in narrow cards.
- Body: **Be Vietnam Pro** 400/500 (`font-sans`): everything else, including subtitles (stylist 23 px / 16.5 px on phones, weight 500, accent; customer 15 px, ink). Drawn for Vietnamese tone-mark stacking.
- Mono (`font-mono`, system stack): tool-call code in the admin call detail only.
- Both web fonts ship `latin`, `latin-ext` and `vietnamese` subsets. Link: `css2?family=Archivo:wdth,wght@62..125,100..900&family=Be+Vietnam+Pro:wght@400;500&display=swap`. If self-hosted later, keep the `vietnamese` subset.
- Scale (classic 12 to 72): `xs` 12, `sm` 14, `base` 16, `lg` 18, `xl` 21, `2xl` 24, `3xl` 36, `4xl` 48, `5xl` 72 px; stage display sizes use `clamp()` up to 104 px (headline) and 150 px (order code). Body leading 1.5; display leading never below 1.04 (stacked marks like "Đầm", "ưỡ" collide). Sentence case everywhere, no all-caps labels. Lines under 75 characters.

## The orb

Canvas 2D, no library: 72 great-circle strands in 4 depth buckets (back threads, a lit core in a deep colour, front threads, a specular highlight), a coloured halo and a tinted contact shadow. Customer strands are warm white and ripple with the mic level; stylist strands are dyed and ripple with the AI audio level. Thinking = faster spin and a pulsing glow; success = a bloom. On first load the ball winds itself from one thread (the single orchestrated moment). Big in the middle at rest, docked next to the subtitles when the stage has content. The state is always also written as text ("Đang nghe bạn", "Stylist đang nói"). Device scale capped at 1.5, backing store sized to the shown size; target 60 fps.

## Spacing, radius, shadow, motion

- Spacing: 4px base (`--spacing`); prefer 8 / 16 / 24 / 40 / 80. Page gutter 16px on phones, 40px from 768px.
- Radius by role: `sm` 4px (badges), `md` 6px (buttons, inputs in the admin and forms), `lg` 14px (sheets), pills (`rounded-full`) for stage controls (language, bag, type, suggestion chip). The orb is the one round object that moves.
- Shadow: `sheet` (paper on mist), `pop` (menus, typed line, bag sheet), `print` (product prints). Tinted with the background's violet, not grey.
- Motion: `fast` 120ms (hover, press), `base` 200ms, `slow` 320ms; stage: `travel` 700 (orb flight), `materialise` 900 + 150 ms stagger (cards out of the orb in a 3D arc), `vanish` 480 (back into the orb, ease-in), `flip` 560 (cards to the contact strip), `zoom` 680 (photo into focus), `word` 700 (set word fade), threads draw 520 and fade 460. Animate opacity and transform only. The orb is the one ambient animation. The background never animates.
- Stage helpers are Motion (motion.dev) presets in `src/stage/motion.ts` (durations mirror the tokens above) used through `Stage` / `Materialise` in `src/stage/Stage.tsx`: `materialise` variants (out of the orb anchor, back into it on exit), `layout` for FLIP, `pathLength` threads drawn once per appearance.
- Reduced motion (OS setting or `?motion=reduce`): `tokens.css` sets CSS animation and transition durations to ~0 under `prefers-reduced-motion: reduce`; the stage presets then use 200 ms opacity fades only, draw no threads, layout changes snap into place with no movement, and the orb stops turning (redraws ~8 fps, voice shown as glow). Same steps, same information.

## Product prints

Photos come in two backdrops, measured on all 751 files: 663 on a grey sweep (corners roughly `#E5E4E3` to `#EDEAE9`), every one exactly 800x1201 (2:3); 88 on pure white, tightly cropped, 83 of them not 2:3. A card is an `aspect-[2/3]` box with the `print-frame` utility: white 6px border (`paper`), `print` shadow, `<img>` with `object-fit: contain`, `loading="lazy"`, width/height set. Cards land with a small tilt by position and straighten on hover/focus. The highlighted card (`aria-current`) gets a 2px ink ring with a 4px ring in its tag colour outside it: coral and saffron alone are under 3:1 on mist, the ink ring carries the state and the tag colour stays. A new photo (another colour) fades in over the old one once it has loaded (opacity only). No `mix-blend-mode`: an earlier `darken` version made photos render blank in Chromium/Electron, and a product photo must never disappear.

## Focus and touch

Every interactive control has the `focus-ring` utility: 2px ink outline, 2px offset, on `:focus-visible` only. Never `outline: none` without a replacement. `md` and `lg` controls are at least 44px tall; `sm` (36px) is for dense admin rows only.

## Components (`src/design`)

- `Button`: `primary` (ink) | `secondary` (outlined) | `ghost` (underlined text), `sm | md | lg`, `loading` (disabled, `aria-busy`, spinner). No variant uses the accent.
- `Input`, `Select`: required `label` (htmlFor + `useId`), optional `hint` and `error`, both linked by `aria-describedby`; `aria-invalid` only when there is an error. `Select` takes `options: {value, label}[]`.
- `Badge`: `neutral | accent | success | warning | danger`; `accent` only for stylist marks.
- Task 10 adds `Price`, `NumberTag`, `ColorChips`, `SizeStock`, `ProductCard`; Task 11 the stage motion presets (`src/stage`); Task 28 the orb. The voice-first prototype that fixed these numbers is described in `docs/superpowers/specs/2026-12-02-voice-first-proposal.md` (prototype: `docs/prototypes/voice-first/index.html`).

Props extend the native element props; `ref` is an ordinary prop (React 19). Tests: `src/design/components/base.test.tsx`.
