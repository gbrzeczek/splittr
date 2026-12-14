# Splittr — Design System ("Inset")

Inset follows iOS conventions: inset grouped lists, large titles, bottom sheets and a floating glass tab bar, while staying neutral enough to feel at home on Android. Amounts carry the visual weight; everything else steps back.

This file is the source of truth for tokens, components and interaction rules. Product behavior lives in [SPEC.md](SPEC.md): SPEC.md wins on *what* a screen does, this file on *how it looks*. Exact copy and screen layouts live in the components themselves.

---

## 1. Principles

1. **Amounts first.** Money is the largest, heaviest text on any screen.
2. **Owe and owed never rely on color alone.** Every balance carries words ("owed to you", "you owe", "you lent"). The accent (iOS system blue) is neither green nor red, so it never reads as a balance.
3. **Thumb zone.** The primary action sits bottom-centre. Sheets open from the bottom, and a sheet's commit button is its last element.
4. **Native when installed.** The installed iOS PWA is the baseline: safe areas, sheet grabbers, large titles, no hover-only affordances.
5. **Offline is calm.** Local writes are instant and get no spinners. Sync state is a small neutral indicator that never blocks the screen.
6. **Quiet surfaces.** Separation comes from the grouped background and cards, not shadows or borders. Only floating layers get shadows.

---

## 2. Color

All colors are CSS custom properties in `frontend/src/styles/tokens.css`, exposed through Tailwind. Components use **semantic tokens only**, never raw hex or Tailwind's default palette.

### 2.1 Core tokens

| Token | Light | Dark | Use |
| :--- | :--- | :--- | :--- |
| `--bg` | `#F2F2F7` | `#000000` | App (grouped) background |
| `--surface` | `#FFFFFF` | `#1C1C1E` | Cards, list groups, sheets |
| `--surface-2` | `#E8E8ED` | `#2C2C2E` | Keys, inputs, tracks, set chips |
| `--border` | `#E3E3E8` | `#2E2E31` | Hairlines, unselected chip outline |
| `--text` | `#1D1D1F` | `#F5F5F7` | Primary text |
| `--text-muted` | `#636366` | `#98989F` | Secondary text, captions, section labels |
| `--accent` | `#007AFF` | `#0A84FF` | Primary buttons, semibold links, active tab, focus ring |
| `--accent-pressed` | `#0062CC` | `#409CFF` | Pressed accent fills |
| `--on-accent` | `#FFFFFF` | `#FFFFFF` | Text/icons on `--accent` (semibold or larger) |
| `--accent-soft` | `#E5F0FF` | `#0F2A47` | Secondary buttons, icon tiles |
| `--on-accent-soft` | `#0055B3` | `#8EC5FF` | Text on `--accent-soft` |
| `--link` | `#0066CC` | `#0A84FF` | Regular-weight accent text (back links) |

Never use `--accent` for regular-weight text: use `--link`.

### 2.2 Semantic tokens

| Token | Light | Dark | Use |
| :--- | :--- | :--- | :--- |
| `--positive` | `#06704A` | `#3FD08D` | Owed to you, "you lent" |
| `--positive-soft` | `#DDF3E9` | `#0F2A1F` | Positive pill background |
| `--negative` | `#BF2A31` | `#FF6B70` | You owe, destructive actions, budget overrun |
| `--negative-soft` | `#FBE3E4` | `#33161A` | Negative pill, destructive button |
| `--warning` | `#A35400` | `#F5B454` | Outside trip dates, budget ≥ 90% |
| `--warning-soft` | `#FDF0DC` | `#33240E` | Warning pill background |
| `--scrim` | `rgba(0,0,0,.40)` | `rgba(0,0,0,.55)` | Behind sheets; behind popovers it also blurs (`backdrop-soft`) |

**Contrast (Apple HIG), both modes:** regular text ≤ 17px needs 4.5:1; text ≥ 18px or semibold needs 3:1; icons and non-text UI need 3:1. Provide stronger variants under `prefers-contrast: more` for colors near a limit.

### 2.3 Member avatar colors

Each person gets a deterministic Splittr Quilt (the group-miniature generator, §7.9) seeded by `"user:" + avatar seed`. The seed is the account id (placeholders use their member id; guests get an opaque hash). Initials sit on a badge in the palette's `pale` color, set in its `deep` color. As a single chart color, use the palette's `mid` (light) or `light` (dark).

### 2.4 Category colors

Used for category tiles (icon in the color on a 14% tint over `--surface`) and chart series. Custom categories pick from the same 8. Colors are decorative: the name is always shown as text.

| Category | Light | Dark | Lucide icon |
| :--- | :--- | :--- | :--- |
| Food | `#E8590C` | `#FF8A4C` | `utensils` |
| Groceries | `#5C940D` | `#94D82D` | `shopping-basket` |
| Transport | `#1C7ED6` | `#4DABF7` | `tram-front` |
| Lodging | `#7048E8` | `#9775FA` | `bed-double` |
| Activities | `#D6336C` | `#F06595` | `ticket` |
| Utilities | `#0C8599` | `#22B8CF` | `plug-zap` |
| Shopping | `#AE3EC9` | `#DA77F2` | `shopping-bag` |
| Other | `#868E96` | `#ADB5BD` | `circle-ellipsis` |

### 2.5 Theme

- Follows `prefers-color-scheme`; *Appearance* (System / Light / Dark) overrides it per device (`splittr.theme`, applied as `data-theme` on `<html>` by an inline head script whitelisted in the CSP by hash).
- `theme-color` is `#F2F2F7` / `#000000`, and dims toward black while a scrim is up (`lib/themeColor.ts`). The iOS status bar style is `default`.

---

## 3. Typography

**Typeface:** the platform font (`-apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, sans-serif`). The PNG card uses self-hosted Inter so exports look the same everywhere. All numbers use `tabular-nums`.

| Style | Size / line | Weight | Tracking | Use |
| :--- | :--- | :--- | :--- | :--- |
| `amount-hero` | 40 / 44 | 800 | −0.02em | *Spent by me* hero |
| `amount-entry` | 48 / 52 | 800 | −0.02em | Amount entry |
| `amount-chart` | 28 / 32 | 800 | −0.02em | Donut centre total |
| `title-large` | 30 / 36 | 800 | −0.02em | Large screen titles |
| `title` | 20 / 26 | 700 | −0.01em | Section and sheet titles |
| `headline` | 17 / 22 | 600 | 0 | Inline nav title, sheet header |
| `body` | 15 / 20 | 400 | 0 | Default text |
| `body-strong` | 15 / 20 | 600 | 0 | Row titles, row amounts |
| `subhead` | 13 / 18 | 400 | 0 | Row secondary line |
| `caption` | 12 / 16 | 500 | 0 | Captions, hints, chart axis |
| `label` | 13 / 18 | 400 | 0 | Section headers and small labels, always `--text-muted`, sentence case |
| `tab` | 10 / 12 | 500 (600 active) | 0 | Tab bar labels |

- Sizes scale with `--u` so desktop browser zoom and text size work; on iOS they follow Dynamic Type while spacing stays on the 4px grid. Layouts must survive 200% text.
- Like a native app, the page never pinch- or double-tap-zooms (`user-scalable=no`, iOS gesture events cancelled); larger text comes from the system text size instead.
- Text inputs are never below 16px (prevents iOS focus zoom). Every e2e journey fails on a focused field under 16px, and `e2e/tests/input-zoom.spec.ts` checks every field of the expense form.
- Never truncate an amount; truncate the title instead. 0-decimal currencies show no minor part.

---

## 4. Layout, spacing & shape

### 4.1 Spacing

4px grid: `4, 8, 12, 16, 20, 24, 32, 40, 48`. Screen gutter 16px (`max(16px, safe-area)`); 24px between inset groups. Rows: 12/16px padding, min height 44px (one line) or 56px (two lines). Dividers are 1px `--border`, inset past the leading icon.

### 4.2 Radius

| Token | Value | Use |
| :--- | :--- | :--- |
| `--r-sm` | 8px | Category tiles, quantity badges |
| `--r-md` | 12px | Inputs, keys, toasts |
| `--r-lg` | 14px | Cards, inset groups |
| `--r-xl` | 18px | Sheet top corners |
| `--r-full` | 9999px | All buttons, chips, pills, tab bar, avatars |

Anything pressable that isn't a list row or a key is a capsule.

### 4.3 Elevation

| Layer | Shadow |
| :--- | :--- |
| Tab bar | Glass recipe (§6.1) |
| Bottom sheet | `0 -8px 32px rgba(0,0,0,.18)` |
| Toast | `0 8px 24px -8px rgba(0,0,0,.35)` |
| Popover / menu | `0 12px 32px -8px rgba(0,0,0,.25)` + 1px `--border` |
| Add button (`shadow-add`) / Groups `+` (`shadow-fab`) | 1.5px inset white highlight + a soft `--accent` glow (`shadow-fab` adds a small dark contact shadow) |
| Pushed screen edge (`--push-shadow`) | `-8px 0 24px rgba(0,0,0,.14)`, over `--backdrop` (`#000`) |

### 4.4 Safe areas

`viewport-fit=cover`. The top bar pads with `env(safe-area-inset-top)`. Everything pinned to the bottom shares `--bottom-edge: max(12px, calc(env(safe-area-inset-bottom) - 12px))`; sheets pad with `--sheet-bottom: max(16px, var(--bottom-edge))`. Scroll content clears the tab bar by its height + offset + 16px.

---

## 5. Iconography

Lucide (`lucide-react`, per-icon imports), stroke 1.75 (2.25 for the add button). 20px in rows and tabs, 24px in navigation, 16px inline. Icons inherit `currentColor`; never emoji. Tabs: Expenses `receipt-text`, Balances `arrow-left-right`, Charts `chart-column`, More `ellipsis`.

---

## 6. Navigation

### 6.1 Tab bar (inside a group)

A floating glass capsule, 62px tall, `bottom: var(--bottom-edge)`, grid `1fr 1fr 56px 1fr 1fr`: **Expenses · Balances · [+] · Charts · More**.

- **Glass:** a `--surface` gradient (45% → 70%) with `backdrop-filter: blur(16px) saturate(1.8)`, a `--glass-edge` rim, a `--glass-hi` top highlight, a soft `--glass-shadow` and a faint 115° specular sheen. Without backdrop-filter or under reduced transparency it falls back to solid `--surface` + 1px `--border`.
- **Active tab:** a sliding liquid-glass pill (accent tint) with spring easing; icon and label in `--accent`, 600. Inactive tabs are `--text-muted`.
- Tabs stay mounted once visited (React `<Activity>`), so scroll and filters survive switching. Tapping the current tab scrolls to top. The bar never hides on scroll.

### 6.2 Add button

A 44px `--accent` circle in the centre slot, 22px plus in `--on-accent`, soft accent shadow; pressed is `--accent-pressed` at scale 0.94. Opens Quick Add. Hidden while any sheet is open and absent in Guest View. Accessible name "Add expense".

### 6.3 Top navigation

- A large title under a compact bar with the back link ("‹ Groups", `--link`) and trailing actions (avatar stack, sync pill). The group miniature sits beside the title (48px) and the collapsed title (24px).
- Scrolling collapses it like UINavigationBar: the glass bar and the inline `headline` title fade in over the last 32px.
- History matches the back link: tab switches replace history entries, and deep-linked screens get Groups underneath, so Back always lands on Groups. Groups stays mounted underneath, and scroll is restored per history entry.
- Where supported, `Groups ↔ Group/Account` uses a View Transition push/pop with the group miniature morphing (`group-mini`); iOS Safari tabs use a CSS slide instead.

### 6.4 Gestures

- **Back swipe (installed iOS):** a 20px left-edge zone drives Splittr's own interactive pop (commit past 40% or on a flick). Disabled while a sheet or menu is open.
- **Android Back / Esc** closes the topmost sheet, panel or menu first (`CloseWatcher`).
- **Pull-to-sync** on Groups and Group: rubber-band pull, a glass sync pill, a haptic detent, then "Up to date" or "Offline".
- **Context menus:** long-press, right-click or `Shift+F10` on group, expense, payment and member rows. The screen blurs behind the scrim, a lifted copy of the row scales to 1.03, and a popover menu blooms beside it. Supports hold → release → tap and hold → drag → release. Opening buzzes (about 20ms on Android). iOS only plays web haptics inside a tap or release, so there the tick comes when the finger lifts.
- **Row swipes:** left reveals Delete; right reveals Duplicate (expenses) or Record (settle-up suggestions). No full-swipe auto-trigger. Touches within 40px of either edge are ignored, only one row is open at a time, and scrolling closes it.

### 6.5 App structure

- **Groups** (root): time-based inset sections (Upcoming, This month, …), each row showing the miniature, name, kind and my balance. Account sits behind the avatar button. Once a group exists, a floating 56px `+` (lower right) opens a popover with **New group** and **Join with link**.
- **Group:** Expenses, Balances, Charts, More.

---

## 7. Components

Shared components live in `frontend/src/components/ui/`. Screens compose them and never restyle them ad hoc.

### 7.1 Buttons

Capsules with a `body-strong` label and at least a 44×44 hit area.

| Variant | Fill | Label | Use |
| :--- | :--- | :--- | :--- |
| Primary | `--accent` | `--on-accent` | One per screen or sheet: the commit |
| Secondary | `--accent-soft` | `--on-accent-soft` | Supporting actions ("Copy link"); use sparingly |
| Ghost | transparent | `--accent` | Cancel, tertiary and inline row actions |
| Destructive | `--negative-soft` | `--negative` | Delete, Leave (always confirmed in-page) |

| Size | Height | Padding | Label |
| :--- | :--- | :--- | :--- |
| `lg` | 52px | full width | 17px / 600, sheet commits |
| `md` | 44px | 0 20px | 15px / 600 |
| `sm` | 32px | 0 14px | 13px / 600 (hit area padded to 44) |

- **Pressed:** darker fill and scale 0.97 over 120ms, styled with the `pressed:` variant (`lib/press.ts`), never `active:`. On touch the state waits 70ms and cancels on a 10px move or a scroll, so scrolling never flashes rows. Keypad, tab bar and `+` use `data-press-instant`.
- **Disabled:** 40% opacity. **Focus-visible:** 2px `--accent` outline, 2px offset.
- Only network-bound actions (sign-in, OCR, email invites) show a spinner, inside the button.

### 7.2 Chips

32px capsules, 13px / 500. Unselected: 1px `--border` outline, `--text-muted`. Set: `--surface-2` fill, `--text`, 600. Chips are neutral, never accent-tinted. They scroll in one row and never wrap.

### 7.3 Segmented control

For mutually exclusive modes (theme, chart currency). Track `--surface-2`, 36px, 3px padding. The thumb is a `--surface` capsule with a small shadow; labels are 13px / 600. The thumb slides 200ms (cross-fades under reduced motion).

### 7.4 Inputs

`--surface-2` fill, `--r-md`, min 44px, `body` text, muted placeholder. Focus is a 2px `--accent` ring; an error is a 2px `--negative` ring plus a `caption` that says what to fix. Labels sit above in `subhead` / 600 (only the expense title field is placeholder-only). Selects keep the system picker with a trailing `chevrons-up-down`. `caret-color` and `accent-color` use `--accent`.

### 7.5 Cards & list groups

`--surface` on `--bg`, `--r-lg`, no shadow, inset hairlines. Section headers sit above in `label`. Day headers ("Day 3 · Sat, Jun 14" + the day total) stick beneath the collapsed nav bar.

### 7.6 Expense row

```
[cat tile 36]  Title (body-strong, truncates)          you lent (caption, muted)
               Ana paid €12.00 (subhead, muted)             €10.65 (body-strong, positive)
```

- The right column is my effect: "you lent" (`--positive`), "you owe" (`--negative`) or "not involved" (muted, no amount).
- Foreign currency: "You paid $96.00 → €88.42".
- 14px muted status icons after the title: `clock` (waiting to sync), `paperclip`, `repeat`. Outside the trip window: a 6px `--warning` dot plus "Outside trip dates".
- **Settlements** share the feed: an `arrow-left-right` tile on `--surface-2`, "Ola paid you", and the amount without a sign (payments are never spending).
- Dates omit the year within the current year.

### 7.7 *Spent by me* hero card

On top of the Expenses tab: `label` "Spent by me" (with my burn rate on trips under way), the amount in `amount-hero` in the group's currency, and other currencies as muted `subhead` lines (never added together). With a private budget, a 6px progress bar follows: `--accent` < 90%, `--warning` 90–100%, `--negative` above. The caption always says "private".

### 7.8 Balances

- My net balance: per currency in `headline`, always with words, and an `sm` primary "Settle up".
- **Pills:** 26px capsules, 12px / 600, tabular. Positive and negative pills use their soft/strong token pairs; neutral uses `--surface-2` / muted.
- **Signs:** balances paired with words have no `+`/`−`. Standalone negatives (discounts) use U+2212.
- **Settle-up row:** payer → payee avatars, the amount, the payee's payment handle with a copy button, and a ghost `sm` "Record" that opens a prefilled settlement sheet.

### 7.9 Avatars & group miniatures

- **Avatar sizes:** 24 (stacks), 32 (chips), 40 (rows), 64 (profile). The quilt fill carries a centred pale initials badge, weight 700. Stacks overlap 30% with a 2px `--bg` ring.
- **Placeholders:** a dashed 1.5px `--text-muted` ring, `--surface-2` fill, muted initials, and "· not joined" after the name.
- **Group miniature:** a rounded square (`--r-md`; `--r-sm` at 24px) with the group photo, or a deterministic 2×2 Splittr Quilt from `group.id` (12 palettes, no pure green/red).

### 7.10 Receipt avatar chips (itemized split)

32px capsule with a 24px avatar and first name. Off: dashed `--border`, muted. On: solid 1.5px `--accent` border, `--surface`. A long-press opens a quantity stepper, and quantities above 1 show a "2×" badge. Tax/tip/discount rows sit below a hairline, marked "Distributed proportionally".

### 7.11 Bottom sheets

- `--surface`, `--r-xl` top corners, a 36×5 grabber, `--scrim` behind. Page scroll is locked.
- **Detents:** medium (fits content, ≤ 85%) and large (full height minus `--sheet-top`). Drag up to grow; drag or flick down to step back or dismiss, with scrim fade and rubber-banding. A scroll that hits the top of the body turns into the dismiss drag. Dirty forms confirm discard inside the sheet.
- **Receding screen:** behind a large sheet on phones, the screen scales back with 12px corners on black, like an iOS page sheet.
- **Panels:** pushed panels (pickers, forms, history) show a back chevron in `--link` and slide in from the right; Esc/Back steps back one panel.
- The commit is always last. In long forms it is pinned to the bottom on a `--surface` band with a 16px fade above.

### 7.12 Quick Add & expense editor

Quick Add opens at the large detent so the keypad and commit are fully visible:

1. Header: "New expense", plus a ghost "Scan receipt" when OCR is on (or offline).
2. Title field ("What was it for?"; optional, never auto-focused).
3. The amount in `amount-entry`, driven by the keypad; swiping across it deletes a digit.
4. A `caption` split hint with the exact allocation ("4 people · €16.12–€16.13 each").
5. **Defaults card** (`--surface-2`, `--r-lg`): columns for Paid by, Split, Currency and Date (icon, `label` caption, `body-strong` value + small chevron), then a full-width Category row. Each opens a picker panel. Solo groups drop Paid by and Split. Dividers are `--text` at 14% (`--border` vanishes on `--surface-2` in dark mode).
6. **Keypad:** a 4×3 grid of 52px `--surface-2` keys, 8px gaps, 24px / 500. Keys fire on `pointerdown` with haptics. If that touch then moves more than 10px or is cancelled (a sheet swipe or scroll), the key is taken back. The decimal key follows the locale and the currency's minor units. A long press on backspace clears.
7. An `lg` primary "Add expense", disabled at 0. The sheet closes at once and the row animates in.

The form is saved on every change and reopens after iOS evicts the app.

**Full editor** (same sheet, also used for editing): the same title, amount and defaults card, a rate field for foreign currencies, then:
- **Paid by** collapses to a single row while one person paid evenly.
- **Paid by / Split sections:** the header shows the mode ("Split Evenly ⌄", a popover menu) and the quick chips. Each member row is 52px with a 32px avatar. Evenly uses a whole-row toggle with a 24px round check. In Exact and Percent, a non-zero value includes the member. Shares uses a − n + stepper. A `caption` summary follows, with a progress bar while values are unassigned.
- **Items mode:** item cards with receipt chips (§7.10), then Tax / Tip / Discount.
- **Extras card:** Notes, Repeat (new expenses only) and Photos (64px thumbnails, up to 10).
- The pinned `lg` commit ("Save" when editing). Editing adds a ghost Cancel in the header.

### 7.13 Toasts

Inverse colors (`--text` background, `--bg` text), `--r-md`, 12/16px padding, `body`. The action uses `--toast-action`. Sits 12px above the tab bar (or the safe area). 5s, or 8s with Undo, paused while touched; one at a time; swipe to dismiss. Rendered outside the app root so a receding screen never scales it.

### 7.14 Sync indicator & conflicts

A neutral pill in the nav bar (`--surface-2`, muted, 6px dot, 12px / 600): "Offline · 3 queued", or "Syncing…" (pulsing dot) while this device's writes push. Hidden when synced. Conflicts and rejected writes surface as one-time toasts, with "View" opening the entity's history.

### 7.15 Cards on Groups

The iOS "Add to Home Screen" helper (iOS Safari, not standalone, not dismissed) and the notification offer (push available, not yet asked) are `--surface` inset cards at the top of Groups, each with a ghost "Not now" remembered per device. "Turn on" requests permission from the tap.

### 7.16 Guest View (`/g/:token`)

The same screens, read-only: no add button (four tabs), no swipes or edit affordances, a `--surface-2` banner with `eye` ("View only · shared by Marek"), balances phrased in the third person with payees' payment handles, expense rows showing totals, and no photos.

### 7.17 Links, joining & leaving

- **Secret links:** invite and guest links are stored hashed, so a new link is shown **once** in a sheet: a read-only field, who can use it and for how long, "Splittr can't show this link again", then "Copy link" (secondary) and "Share" (primary; Copy becomes primary without Web Share).
- **Join screen** (`/invite/:token`): the group, who invited you, and a radio list of unclaimed placeholders ("Are you one of these people?") with the primary "Join as Ola". Signed-out visitors go through sign-up or sign-in and come back.
- **Leave warning:** with a non-zero balance, the leave sheet shows a `--warning-soft` box ("You still owe $12.00 in this group…"), and the destructive button reads "Leave anyway".

### 7.18 Empty states

Centred: a 48px muted icon, a `title`, a `subhead` and one button.

### 7.19 Switch

51×31 capsule: `--accent` track on, `--surface-2` off, a 27px `--surface` thumb sliding 200ms. `role="switch"`, labelled like its row, hit area padded to 44px.

---

## 8. Charts (Recharts)

The Charts tab shows a currency switch (several currencies), a sticky person filter (Everyone / You / members), Summary and Averages lists, then **By category** (donut), **Spend per day/month** (line) and **By person** (bars). Each card has a "Show as table" toggle and a text legend, so color is never the only key. Settlements are never plotted.

- **Colors:** category colors (§2.4) and member chart colors (§2.3). The active filter capsule is `--accent-soft` / `--on-accent-soft` with a 1.5px `--accent` border.
- **Axes:** horizontal gridlines only (1px `--border`), `caption` muted axis text, no axis lines; compact currency ticks ("$1.2K").
- **Donut:** 2px `--surface` gaps, starts at 12 o'clock, a thin 74–92% ring with the total in `amount-chart`. Subcategories roll up into their parent; tapping a parent with subcategory spend drills down.
- **Line:** 2px `--accent` monotone with a 12% area and a 5px end dot. My series is dashed `--text-muted`.
- **Bars:** horizontal, 4px end radius, 60% band.
- Tooltips: `--surface`, `--r-md`, popover shadow. No animation under reduced motion.

---

## 9. PNG summary card

Drawn on the device with Canvas 2D (`frontend/src/features/exports/card.ts`): 1080 × 1350 px, **always light** (colors read from `.theme-light` tokens), with real names (never "You") and never the private budget. Inter must be loaded before drawing so the card renders offline.

1. A 280px `--accent` header: the group miniature (128px circle, 6px white ring), the name (64px / 800, white) and the trip dates.
2. **Total spent** and **Spent by me** cards (72px / 800, shrunk to fit), with other currencies below.
3. **Settle up:** up to 5 transfers with avatars, then "+N more in Splittr".
4. **By category:** a 48px stacked capsule bar with a legend of the top 4 + Other.
5. Footer: the wordmark and export date. Background `--bg`, 48px padding.

---

## 10. Motion

| Interaction | Duration | Easing |
| :--- | :--- | :--- |
| Button / key press | 120ms | `ease-out`, scale 0.97 (0.94 add button) |
| Toast in/out | 200ms | `ease-out` slide + fade |
| Sheet present/dismiss, screen recede | 360ms | `cubic-bezier(.32,.72,0,1)` |
| Sheet detent / panel push | 360ms / 320ms | `cubic-bezier(.32,.72,0,1)` |
| Segmented thumb, tab pill | 200ms | `cubic-bezier(.2,.8,.2,1)` |
| New row inserted | 240ms | height expand + fade from accent-soft |
| Tab content switch | 180ms | `cubic-bezier(.2,.8,.2,1)`, 14px toward the tab |
| Back swipe settle | 160–320ms | `cubic-bezier(.2,.8,.2,1)` |

- Animate `transform` and `opacity` only.
- Under `prefers-reduced-motion`, sheets and toasts fade only (150ms), presses don't scale, and pulses are static.
- **Haptics:** the Vibration API on Android; on iOS 18+, the system selection tick via a hidden `<input type="checkbox" switch>`.

---

## 11. Implementation notes

- `src/designRules.test.ts` (in `make test`) fails on color literals, made-up type sizes and radii, and inline type styles outside `tokens.css` and a short list of files, each with its reason.
- Tokens are defined in `tokens.css` for `:root` (light), `prefers-color-scheme: dark` (unless `data-theme="light"`) and `[data-theme="dark"]`, then exposed to Tailwind (`bg-surface`, `text-muted`, `rounded-lg`, …). Type styles are utilities (`text-amount-hero`, `text-label`, …).
- **`Amount`** takes integer `minor`, `currency` and an optional effect. It builds the string with string operations and `Intl.NumberFormat(...).formatToParts`, never dividing into a float, and gives a full accessible label ("owed to you, 86.40 euros").
