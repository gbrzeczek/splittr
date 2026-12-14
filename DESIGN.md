# Splittr — Design System ("Inset")

The approved visual design for the Splittr PWA. Inset follows iOS conventions: inset grouped lists, large titles, bottom sheets, and a floating glass tab bar. It also stays neutral enough to feel at home on Android. Amounts carry the visual weight; everything else steps back.

This document is the source of truth for tokens, components, and interaction rules. Product behavior lives in [SPEC.md](SPEC.md). When the two disagree about *what* a screen does, SPEC.md wins; when they disagree about *how it looks*, this file wins.

---

## 1. Principles

1. **Amounts first.** Money is the largest, heaviest text on any screen. Everything else (chrome, icons, labels) is quieter.
2. **Owe and owed never rely on color alone.** Every balance carries words ("owed to you", "you owe", "you lent") as well as green/red. The brand accent (iOS system blue) is deliberately neither green nor red, so it never reads as a balance.
3. **Thumb zone.** The primary action is in the bottom-centre of the screen. Sheets open from the bottom, and each sheet's commit button is its last element.
4. **Native when installed.** The installed iOS standalone PWA is the baseline: safe areas, sheet grabbers, large titles, no hover-only affordances.
5. **Offline is calm.** Local writes are instant, so there are no spinners for them. Sync state is a small, neutral indicator and never blocks the screen.
6. **Quiet surfaces.** Separation comes from the grouped background and white cards, not from shadows or borders. Shadows are reserved for things that float (sheets, the tab bar, toasts).

---

## 2. Color

All colors are defined as CSS custom properties and consumed through Tailwind (see §11). Components use **semantic tokens only**, never raw hex.

### 2.1 Core tokens

| Token | Light | Dark | Use |
| :--- | :--- | :--- | :--- |
| `--bg` | `#F2F2F7` | `#000000` | App background (grouped background) |
| `--surface` | `#FFFFFF` | `#1C1C1E` | Cards, list groups, sheets, tab bar base |
| `--surface-2` | `#E8E8ED` | `#2C2C2E` | Keypad keys, inputs, segmented-control track, progress track, set chips |
| `--border` | `#E3E3E8` | `#2E2E31` | Hairline dividers inside list groups, unselected chip outline |
| `--text` | `#1D1D1F` | `#F5F5F7` | Primary text |
| `--text-muted` | `#636366` | `#98989F` | Secondary text, captions, section labels, inactive tab labels |
| `--accent` | `#007AFF` | `#0A84FF` | Primary buttons, semibold links and ghost buttons, active tab, add button, focus ring, progress fill |
| `--accent-pressed` | `#0062CC` | `#409CFF` | Pressed state of accent fills |
| `--on-accent` | `#FFFFFF` | `#FFFFFF` | Text/icons on `--accent` (always semibold or larger, see contrast rule) |
| `--accent-soft` | `#E5F0FF` | `#0F2A47` | Secondary buttons, icon tiles |
| `--on-accent-soft` | `#0055B3` | `#8EC5FF` | Text on `--accent-soft` |
| `--link` | `#0066CC` | `#0A84FF` | Regular-weight accent text (back links in the nav bar and sheets). `--accent` is too light for regular text in light mode |

The neutrals are Apple's grouped-list grays with no blue tint; the accent is Apple's system blue. Never use `--accent` for regular-weight text: use `--link`.

### 2.2 Semantic tokens

| Token | Light | Dark | Use |
| :--- | :--- | :--- | :--- |
| `--positive` | `#06704A` | `#3FD08D` | Owed to you, "you lent" |
| `--positive-soft` | `#DDF3E9` | `#0F2A1F` | Positive pill background |
| `--negative` | `#BF2A31` | `#FF6B70` | You owe, destructive actions, budget overrun |
| `--negative-soft` | `#FBE3E4` | `#33161A` | Negative pill and destructive button background |
| `--warning` | `#A35400` | `#F5B454` | Expense outside trip dates, budget ≥ 90% |
| `--warning-soft` | `#FDF0DC` | `#33240E` | Warning pill background |
| `--scrim` | `rgba(0,0,0,.40)` | `rgba(0,0,0,.55)` | Behind sheets and dialogs; behind popovers (context menus, the category popover, the Groups `+` menu) it also blurs the screen (`backdrop-soft`: `blur(10px) saturate(1.2)`, off under reduced transparency) |

**Contrast (Apple HIG):** text must meet these minimum ratios against its background, in both modes:

| Text | Minimum |
| :--- | :--- |
| Regular weight, 17px or smaller | 4.5:1 |
| 18px or larger, any weight | 3:1 |
| Bold/semibold (600+), any size | 3:1 |
| Icons and non-text UI (tab icons, chip outlines, focus ring) | 3:1 |

Colors that only reach 3:1 (such as an iOS-style system blue) may be used for fills, icons, and semibold labels, but not for regular-weight body or link text. When a color is near a limit, provide a stronger variant under `@media (prefers-contrast: more)`, as iOS does for Increase Contrast. Re-check with a contrast tool whenever a value changes.

### 2.3 Member avatar colors

Each person gets their own deterministic Splittr Quilt (the same generator and 12 palettes as group miniatures, §7.10), seeded by `"user:" + avatar seed` so it never matches a group's quilt. The **avatar seed** is the person's account id, so someone looks the same in every group, on Account and in the people picker; placeholder members (no account yet) use their member id. The guest view gets an opaque `avatar_seed` (a hash of the account id) instead of the id itself.

Initials sit on a badge in the palette's `pale` color, set in its `deep` color, so they read the same in light and dark mode. Where a person needs one solid color (chart series), use the palette's `mid` in light mode and `light` in dark mode.

### 2.4 Category colors

These are used for category icon tiles (icon in the color, tile background = color at 14% over `--surface`) and for chart series.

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

Category colors are decorative. Category names are always shown as text next to the tile or in the chart legend. Custom group categories pick from this same set of 8.

### 2.5 Theme switching

- Default: follow the system (`prefers-color-scheme`).
- Override: **More → Appearance → System / Light / Dark** (also in Account), stored per device in `localStorage` (`splittr.theme`) and applied as `data-theme="light|dark"` on `<html>` (alongside `<meta name="theme-color">`) before first paint by a tiny inline script in `<head>`. The Content Security Policy authorizes it by exact SHA-256 hash rather than `'unsafe-inline'`, avoiding a parser-blocking external script fetch on cold open.
- Set `<meta name="theme-color">` for both schemes (`#F2F2F7` light, `#000000` dark) and `color-scheme: light dark`.
- iOS standalone: `apple-mobile-web-app-status-bar-style` = `default` (keeps status-bar text readable in both themes).
- While a sheet, context menu or the Groups `+` menu dims the screen, `theme-color` dims with it (the color mixed 40% toward black: `#F2F2F7` → `#919194`; black stays black), so the status bar doesn't stay a bright strip above the scrim (`lib/themeColor.ts`).

---

## 3. Typography

**Typeface:** the platform font: SF Pro on Apple devices, Roboto on Android, Segoe UI on Windows. Stack: `-apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, sans-serif`. Nothing is downloaded for the UI.

**PNG exports** use Inter (variable), **self-hosted** via `@fontsource-variable/inter` and precached by the service worker, so a shared image looks the same whichever device made it and renders offline (§9).

**Every number** uses tabular figures: `font-variant-numeric: tabular-nums`. Apply it globally on `body`.

| Style | Size / line height | Weight | Tracking | Use |
| :--- | :--- | :--- | :--- | :--- |
| `amount-hero` | 40 / 44 | 800 | −0.02em | *Spent by me* hero |
| `amount-entry` | 48 / 52 | 800 | −0.02em | Quick Add amount |
| `amount-chart` | 28 / 32 | 800 | −0.02em | Total in the centre of the category donut |
| `title-large` | 30 / 36 | 800 | −0.02em | Large screen titles (group name, "Groups") |
| `title` | 20 / 26 | 700 | −0.01em | Section and sheet titles |
| `headline` | 17 / 22 | 600 | 0 | Inline nav title, sheet header |
| `body` | 15 / 20 | 400 | 0 | Default text |
| `body-strong` | 15 / 20 | 600 | 0 | List row titles, row amounts |
| `subhead` | 13 / 18 | 400 | 0 | Row secondary line ("Ana paid €12.00") |
| `caption` | 12 / 16 | 500 | 0 | Captions, hints, chart axis |
| `label` | 13 / 18 | 400 | 0, sentence case | Section headers and small field labels ("Spent by me", day headers), always `--text-muted` |
| `tab` | 10 / 12 | 500 (600 active) | 0 | Tab bar labels |

- Sizes are design pixels of type (`--u`, 1/16 rem) so browser zoom and text scaling work. Layouts must survive 200% text without clipping amounts.
- **Dynamic Type:** on iPhone and iPad (`@supports (font: -apple-system-body) and (-webkit-touch-callout: none)`), `html` takes `font: -apple-system-body`, `--u` becomes 1/17 of it (17px is the system default), and Tailwind spacing is pinned to 4px. The type scale then follows the system text size setting like native apps, while spacing stays put. Text inputs never drop below 16px.
- **Amount anatomy:** the currency symbol, major part and minor-unit part render at full size and full opacity in tabular figures (e.g. €412.80). For 0-decimal currencies (JPY, KRW) there is no minor part.
- Never truncate an amount. Truncate the row title instead.

---

## 4. Layout, spacing & shape

### 4.1 Spacing

4px base grid. Allowed steps: `4, 8, 12, 16, 20, 24, 32, 40, 48`.

- Screen side gutter: **16px**, written as `max(16px, env(safe-area-inset-left))` / `-right`.
- Inset list groups and cards sit 16px from the screen edges, with 24px between groups.
- List row padding: 12px vertical, 16px horizontal. Minimum row height is 56px for two-line rows and 44px for one-line rows.
- Divider inside a list group: 1px `--border`, inset to start after the leading icon (iOS style).

### 4.2 Radius

| Token | Value | Use |
| :--- | :--- | :--- |
| `--r-sm` | 8px | Category icon tiles (36px), quantity badges |
| `--r-md` | 12px | Inputs, keypad keys, toasts |
| `--r-lg` | 14px | Cards, inset list groups, hero card |
| `--r-xl` | 18px | Bottom sheet top corners |
| `--r-full` | 9999px | **All buttons, chips, pills, tab bar, add button, avatars** |

Buttons and anything else pressable that isn't a list row or a key are **always capsules**.

### 4.3 Elevation

Flat by default. Only floating layers get shadows:

| Layer | Shadow |
| :--- | :--- |
| Tab bar (glass) | see §6.1 |
| Bottom sheet | `0 -8px 32px rgba(0,0,0,.18)` |
| Toast | `0 8px 24px -8px rgba(0,0,0,.35)` |
| Popover / menu | `0 12px 32px -8px rgba(0,0,0,.25)`, plus 1px `--border` |

### 4.4 Safe areas

- `viewport-fit=cover` is required in the viewport meta.
- The top navigation pads with `env(safe-area-inset-top)`.
- Everything pinned to the bottom edge shares one gap, `--bottom-edge: max(12px, calc(env(safe-area-inset-bottom) - 12px))`: 22px on iPhones with a home indicator (34px inset), just clear of the indicator the way system-style floating bars sit, and 12px without an inset. The tab bar offsets by it, toasts outside a group sit on it, and sheets pad their last element with `--sheet-bottom: max(16px, var(--bottom-edge))`.
- Scrollable content gets bottom padding = tab bar height + its bottom offset + 16px, so the last row scrolls clear of the floating bar.

---

## 5. Iconography

- **Lucide** (`lucide-react`), imported per icon (tree-shaken).
- Stroke width **1.75** (2.25 for the add button's plus). Sizes: 20px in rows and tabs, 24px in navigation, 16px inline with text.
- Icons inherit `currentColor`. Never use emoji as UI icons.
- Tab icons: Expenses `receipt-text`, Balances `arrow-left-right`, Charts `chart-column`, More `ellipsis`.

---

## 6. Navigation

### 6.1 Floating glass tab bar (inside a group)

The tab bar is a floating capsule with five slots: **Expenses · Balances · [ + ] · Charts · More**.

- **Position:** `left/right: max(12px, safe-area + 12px)`, `bottom: var(--bottom-edge)` (§4.4).
- **Size:** height 62px, inner padding 5px.
- **Grid:** `1fr 1fr 56px 1fr 1fr`. Tabs are icon (20px) over label (`tab` style).
- **Active tab:** a sliding liquid-glass capsule pill behind the tab (`glass-pill`: an `--accent` tint from 12% to 22% top-to-bottom under a soft top glow, a `--glass-edge` rim, a `--glass-hi` top highlight, an accent-tinted lift shadow, and the same 115° specular sheen, relying on the parent tab bar's backdrop blur rather than a nested `backdrop-filter`; it falls back to a flat `--accent` 14% fill under the fallbacks below), gliding across slots with spring easing (no slide under reduced motion). The icon and label turn `--accent`, weight 600. Switching tabs animates content directionally (left/right matching tab order).
- **Inactive tabs:** `--text-muted`.
- **Tab state:** each tab stays alive once visited (React `<Activity>`), so its scroll position, Charts filters and open sections survive switching. Tapping the tab you're on scrolls it smoothly to the top.
- **Glass recipe:**
  ```css
  background: linear-gradient(180deg,
    color-mix(in srgb, var(--surface) 45%, transparent),
    color-mix(in srgb, var(--surface) 70%, transparent));
  backdrop-filter: blur(16px) saturate(1.8);
  box-shadow:
    inset 0 0 0 1px var(--glass-edge),        /* light: rgba(255,255,255,.8)  dark: rgba(255,255,255,.14) */
    inset 0 1.5px 0 var(--glass-hi),          /* light: rgba(255,255,255,.95) dark: rgba(255,255,255,.22) */
    0 12px 26px -10px var(--glass-shadow),    /* light: rgba(20,24,40,.22)    dark: rgba(0,0,0,.6) */
    0 2px 6px -2px var(--glass-shadow);
  ```
  Add a faint specular sheen as a `::before` (`linear-gradient(115deg, --glass-hi 0%, transparent 26% 72%, --glass-hi/45% 100%)` at 55% opacity, `pointer-events: none`).
- **Fallbacks:** under `@supports not (backdrop-filter: blur(1px))` or `@media (prefers-reduced-transparency: reduce)`, use a solid `--surface` with a 1px `--border` outline and keep the shadow. While a route View Transition (`html[data-vt]`) is running, `.glass` and `.glass-bar` temporarily render a higher-opacity frosted tint with `backdrop-filter: none` so the root transition snapshot never shows an unblurred transparent bar before the live DOM takes over.
- The bar stays visible while scrolling (no hide-on-scroll), so the add button is always reachable.

### 6.2 Add button

- **Size and color:** a 44px circle centred in the tab bar's middle slot, filled with `--accent`, plus icon 22px in `--on-accent`.
- **Shading:** a subtle top highlight (`inset 0 1.5px 0 rgba(255,255,255,.4)`) and a soft accent shadow (`0 6px 14px -6px` accent at 70%).
- **Action:** tap opens Quick Add. The pressed state is `--accent-pressed` with scale 0.94.
- **Visibility:** it's **hidden whenever any sheet is open** and absent in the read-only Guest View.
- **Accessible name:** "Add expense".

### 6.3 Top navigation

- **Large title** (`title-large`) under a fixed compact bar holding the back link ("‹ Groups", `--accent`) and trailing actions (member avatar stack, sync indicator). Tapping the member avatar stack opens the More tab scrolled to Members. Inside a group (and in Guest View), the group's miniature — either its custom photo or its deterministic geometric quilt — sits as a 48px rounded-square (`--r-md`) beside the large title and a 24px (`--r-sm`) beside the collapsed inline title. Inside a group, tapping the 48px miniature opens the photo picker to add or change the group photo (online only; removing it stays in Group settings). On root screens without a back link (Groups, Guest View), trailing actions sit inline with the large title and move into the collapsed glass bar on scroll.
- **Collapsing:** scroll-linked, like UINavigationBar: as the large title slides under the bar, the bar's glass background (square-edged, full width, bottom hairline) and the centred inline `headline` title fade in proportionally, over the last 32px before the title is fully covered.
- **History matches the back link:** switching tabs and opening Members replace the current history entry instead of adding one. The back link steps back when the group list is the entry underneath, and otherwise replaces the current entry. Opening a group or Account directly, from the home screen or a notification, puts the group list underneath it. This way the edge swipe and browser Back go to Groups and stop there. On browsers supporting the **View Transitions API** (when motion is allowed; not in iOS Safari tabs, where WebKit leaves the area behind the bottom toolbar blank during the transition, so those use the CSS slide-in), programmatic `Groups ↔ Group / Account` navigation uses a native iOS-style horizontal push/pop transition, and the group miniature morphs between its list row and the 48px header image (`view-transition-name: group-mini`).
- **Navigation stack:** Groups stays mounted (hidden by `<Activity>`) underneath Group and Account, so going back is instant and keeps its state.
- **Scroll memory:** a pushed screen starts at the top; going back restores where that screen was; a cold launch resumes the last position (SPEC §1.5). Scroll positions are kept per history entry.
- **Interactive back swipe (installed iOS app):** the system's own swipe is a screenshot cross-fade, so touches starting within 20px of the left edge are claimed (taps there are re-dispatched as clicks) and drive Splittr's own swipe: the screen follows the finger with a soft left shadow, Groups slides in underneath from −30% with a 10% dim that lifts, and releasing past 40% of the width (or a flick) commits. Disabled while a sheet or context menu is open. Safari tabs and Android keep the system gesture.
- **Android Back / Esc** closes the topmost sheet, sheet panel, context menu or `+` menu before leaving the screen (`CloseWatcher`).
- **Pull-to-sync:** pulling down at the top of Groups or a Group screen pulls the content down with rubber-band resistance (the large title stretches up to ~10%), reveals a floating glass sync pill with a haptic detent, triggers an immediate sync pull and briefly confirms "Up to date" (or "Offline").
- **Long-press context menus:** touch-and-holding (or right-clicking / `Shift+F10`) a group row, expense/payment row, or member row in Balances blurs the screen behind the scrim, lifts a copy of the row in place (`--surface`, `--r-lg`, popover shadow, scale 1.03 spring) and blooms a floating popover menu (`--surface`, `shadow-popover`, spring bloom) beside it, supporting both hold → release → tap and hold → drag → release, keeping surfaces quiet at rest while exposing quick actions (Add expense, Mute/Unmute, Edit, Change currency, Duplicate, Record payment, Copy payment handle, Leave/Delete). **Change currency** opens the expense editor straight on its Currency picker (with the rate field), whose button reads **Save**; if the new currency leaves something invalid (a missing rate, too many decimals), Save shows the full editor with the error instead. Rows taller than 40% of the screen skip the lifted copy.
- **Trip subtitle** under the large title, in `subhead` muted: "Trip · Jun 12–18 · Day 3 of 7".

### 6.4 App structure

- **Groups** (root): large title "Groups". Groups are divided into time-based inset sections (`Upcoming`, `This month`, `Last month`, `Earlier this year`, `Last year`, and earlier years by year number), placed by entered trip dates first or, as a fallback, the latest live expense date (ignoring payments; empty groups fall back to creation date). Each group is an inset row showing the group photo or generated quilt miniature, its name and kind, and your net balance in that group. Account sits behind the avatar button at top-right. When there are no groups, "New group" (primary `lg`) and "Join with link" (ghost) sit inside the empty state. Once the user has at least one group, a floating 56px `--accent` `+` button sits in the lower right (aligned with the right gutter at `--sheet-bottom`, hidden while any sheet is open, with matching scroll clearance and toast offset); tapping it dims and blurs the screen with the popover scrim, rotates `+` into `×`, and smoothly expands a popover menu above it with **New group** (`--accent-soft` row highlight; the New group sheet also includes a searchable picker for adding people from your other groups) and **Join with link**.
- **Group:** tab bar with Expenses, Balances, Charts and More (settings, members, invites, guest link, export, activity log, appearance, notifications).

---

## 7. Components

### 7.1 Buttons

All buttons are capsules (`--r-full`) and use the `body-strong` label style. The minimum hit area is 44×44 even when the visual is smaller.

| Variant | Fill | Label | Use |
| :--- | :--- | :--- | :--- |
| Primary | `--accent` | `--on-accent` | One per screen or sheet: the commit action |
| Secondary | `--accent-soft` | `--on-accent-soft` | Supporting actions that need more weight than a ghost button ("Copy link", "Save image"). Use sparingly: a screen full of tinted capsules has no hierarchy |
| Ghost | transparent | `--accent` | Cancel, tertiary links, inline row actions ("Record", "Attach photo") |
| Destructive | `--negative-soft` | `--negative` | Delete, Leave group (always confirmed in-page) |

| Size | Height | Padding | Label |
| :--- | :--- | :--- | :--- |
| `lg` | 52px | full width | 17px / 600 — sheet commit buttons |
| `md` | 44px | 0 20px | 15px / 600 — default |
| `sm` | 32px | 0 14px | 13px / 600 — inline in rows (hit area padded to 44) |

**States:**
- Pressed: darker fill (`--accent-pressed`, or 8% `--text` overlay on soft fills) and scale 0.97 over 120ms.
- **Touch press timing:** on touch screens the pressed state waits 70ms and is cancelled when the finger moves 10px or the page scrolls, so scrolling never flashes the row under the finger; a quick tap still flashes it for 110ms. Controls that never scroll (keypad, tab bar, Groups `+`) highlight instantly (`data-press-instant`). Components style it with the `pressed:` variant (`lib/press.ts` sets `data-pressed`), never `active:`.
- Disabled: 40% opacity, not focusable.
- Focus-visible: 2px `--accent` outline with 2px offset.

**No loading spinners for local writes.** Writes to Dexie are instant; only network-bound actions (login, OCR scan, invite email) may show a spinner, and it goes inside the button in place of the label.

### 7.2 Chips (Quick Add defaults)

- **Size:** 32px tall capsule with padding 0 12px, `caption`-sized text at 13px / 500.
- **Unselected:** 1px `--border` outline, `--text-muted` label.
- **Set/active:** `--surface-2` fill, `--text` label, weight 600. Chips are neutral, never accent-tinted, so the only blue in the Quick Add sheet is the commit button.
- **Behavior:** a chip *shows* a current value or quick choice (e.g. "Today" / "Yesterday" in the date picker); tapping it applies or opens it. Chips scroll horizontally in one row and never wrap.

### 7.3 Segmented control (split modes)

Used for mutually exclusive modes: **Evenly / Exact / Percent / Shares / Items** (for both payers and participants), and for Light/Dark/System.

- **Track:** `--surface-2`, capsule, height 36px, padding 3px.
- **Thumb:** `--surface` capsule with `0 1px 3px rgba(0,0,0,.12)`. The label is 13px / 600 `--text`; unselected labels are `--text-muted`.
- **Motion:** the thumb slides 200ms (cross-fades under reduced motion).

### 7.4 Inputs

- **Field:** `--surface-2` fill, `--r-md`, 44px minimum height, 12px horizontal padding, `body` text. Placeholder is `--text-muted`.
- **Focus:** 2px `--accent` ring.
- **Error:** 2px `--negative` ring plus a `caption` message below in `--negative` that says what to fix.
- **Labels:** sit above the field in `subhead` / 600. Never use placeholder-only labels except for the Quick Add title field ("What was it for?").
- **Font size:** 16px minimum on text inputs, so iOS doesn't zoom on focus.
- **Selects** keep the system picker (the most native choice on each platform) and show a trailing `chevrons-up-down` icon in `--text-muted` so they read as pickers.
- **Tint:** the caret and native controls (checkboxes, date pickers) use `--accent` (`caret-color`, `accent-color`).
- Title fields capitalize sentences and set `enterkeyhint`.

### 7.5 Cards & list groups

- **Inset group:** `--surface` on `--bg`, `--r-lg`, no shadow, rows separated by inset hairlines.
- **Section header:** above a group, 16px from the edge, in the `label` style and `--text-muted` ("Day 3 · Sat, Jun 14", with the day total right-aligned in tabular figures).
- **Day headers:** sticky beneath the collapsed nav bar.

### 7.6 Expense row

```
[cat tile 36]  Title (body-strong, truncates)          you lent (caption, muted)
               Ana paid €12.00 (subhead, muted)             €10.65 (body-strong, positive)
```

- **Right column:** your effect on that expense:
  - "you lent" **€x** in `--positive`
  - "you owe" **€x** in `--negative`
  - "not involved" in `--text-muted` with no amount
- **Multi-currency:** the secondary line reads "You paid $96.00 → €88.42". The original amount comes first; the converted base amount follows the arrow.
- **Outside trip window:** add a 6px `--warning` dot plus "Outside trip dates" in the secondary line.
- **Pending sync:** a 14px `clock` icon in `--text-muted` after the title. Accessible label: "Waiting to sync".
- **Has attachment:** a 14px `paperclip` icon, also muted.
- **Recurring:** a 14px `repeat` icon, also muted, on expenses a recurring rule created.
- **Settlement rows** sit in the same feed: an `arrow-left-right` icon on a `--surface-2` tile, "Ola paid you", the note (or "Payment") as the secondary line (plus "· settles €3.00" when paid in another currency), and the paid amount in `body-strong` without a sign (payments are never spending).
- **Feed grouping:** rows are grouped under date section headers, newest first. Inside a trip's dates the header reads "Day 3 · Fri, Dec 4", otherwise "Fri, Dec 4"; the day's expense total sits right-aligned in `label` muted with amount anatomy (several currencies are joined with " + "; payments don't count). The guest view uses the same headers.
- **Detail:** tapping a row opens a sheet with the amount, category and date, the rate line for foreign currencies ("1 USD = 0.921042 EUR · €88.42 locked on this expense"), *Paid by* and *Split* lists, items, notes, photos (3-column square thumbnails with a remove button, *Add photo*), then *History* (ghost), *Delete expense* (destructive) and *Edit* (primary).
- **Swipe gestures:** swipe left on expenses or payments to reveal Delete (destructive), then tap Delete for soft-delete with smooth height collapse and Undo toast. Swipe right on expenses to reveal **Duplicate** (dated today, with Undo toast), and on settlement suggestions in Balances to reveal **Record**, then tap to run. Both directions rubber-band past the reveal width with no full-swipe auto-trigger. Row swipes ignore touches starting within 40px of either viewport edge (and yield to the interactive back swipe) so system and PWA back gestures never trigger row actions. Only one swipe row stays open at a time, and scrolling closes it automatically.

### 7.7 *Spent by me* hero card

- **Placement:** top of the Expenses tab, above the feed.
- **Card:** `--surface`, `--r-lg`, padding 16px.
- **Row 1:** `label` "Spent by me" on the left; on the right, my burn-rate `label` ("€58.97 / day") on trips under way.
- **Row 2:** the amount in `amount-hero`, in the group's current currency. Spending in other currencies follows as `subhead` muted lines ("+ $120.00 in USD"); they are never added together.
- **Row 3 (only if a private budget is set):** a progress bar, 6px tall, capsule, `--surface-2` track.
  - Fill is `--accent` below 90%, `--warning` from 90–100%, and `--negative` over 100%.
  - The caption below it reads "69% of your private €600 budget", "€42.10 over your budget", and so on.
- **No budget:** a ghost `sm` "Set a private budget" in place of Row 3.
- **Budget sheet** (tap the bar or the ghost button): `title` "Private budget", one amount field "Budget in EUR" with the hint "Only you can see this…", a destructive "Remove budget" when one is set, and the `lg` primary "Save budget".
- **Privacy:** the budget is never shown to other members, so the word "private" stays in the caption.

### 7.8 Balance display

- **Net balance row:** `label` "Net balance", then the amount in `body-strong` at 17px with words ("€86.40 owed to you", "€24.00 you owe", or "Settled up" in muted). A trailing `sm` primary "Settle up" button sits on the right.
- **Pills:** 26px capsules with 12px / 600 text in tabular figures. Positive pills use `--positive-soft` with `--positive` text; negative pills use the negative pair; neutral pills use `--surface-2` with `--text-muted`.
- **Signs:** balances and expense effects paired with words ("owed to you", "you owe", "you lent") omit `+`/`−` signs; standalone negative amounts (such as receipt discounts) use U+2212 (−).

### 7.9 Settlement suggestion row (Balances tab)

```
[avatar] Ola  →  [avatar] You            €48.20
         Revolut @olak  [copy]            [Record]
```

- **Payment details:** the payee's handle (IBAN, Revolut tag, BLIK phone) shows in `subhead` with a 32px ghost copy button. On copy, the toast says "Copied IBAN".
- **Record:** an `sm` ghost button (accessible name "Record payment from Ola to You in EUR") that opens a prefilled settlement sheet.

### 7.9a Balances tab

Balances are per currency (SPEC §1.2). Top to bottom: a `--surface` card with `label` "Net balance", my balance in `headline` with words (one line per currency), and an `sm` primary "Settle up" (prefills my first suggested payment; disabled when settled); the **Settle up** list of suggestion rows (§7.9; "Everyone is settled up" when empty) with the footer "The fewest payments that settle everyone…" ("…per currency. A payment can be made in another currency at an exchange rate." with several currencies); then **Balances**, one row per member with their pill (stacked, one per currency) (people who left show while their balance isn't zero, subtitled "Left the group"), ending with an accent "Record a payment" row. The settlement sheet (large detent) has From/To selects, Amount with a "Paid in" currency select beside it, "Settles balance in", the exchange-rate field when they differ ("Exchange rate: 1 USD in EUR", hint "Settles €3.00, locked on the payment. ECB rate of …" or "Your rate."), Date, Note and the caption "Payments settle balances. They never count as spending."; editing adds a destructive "Delete payment" (Undo toast).

### 7.9b Activity log

Reached from **More → Expenses → Activity** (opening a large bottom sheet over More, matching Categories and Recurring expenses; the conflict toast's View opens the same sheet filtered to that entity with a ghost "Show all" header action). Tapping *History* inside an expense detail sheet opens that expense's history inline inside the same sheet with a back button straight back to the expense. Inside the sheet, entries sit in a `--surface-2` group: **actor** in `body` 600 followed by what happened ("added “Dinner” · €48.10", "recorded a payment: Ola → Ana €12.00"), `subhead` muted before → after lines for edits ("Amount: €10.00 → €12.00"), and a `caption` timestamp. Deleted items that are still deleted get an `sm` secondary "Restore"; overwritten expense/settlement versions get a ghost "Restore this version". Changes by Splittr itself (recurring expenses) show "Splittr" as the actor. Offline, the last loaded page shows with a muted note.

### 7.9c More tab additions

An **Expenses** group above Members: Categories (sheet listing this group's categories with parent subtitles for subcategories, a *From your other groups* section ordered by recently used groups for one-tap reuse, then the 8 built-ins with their default subcategories listed as subtitles; the category form has a name, optional *Under category* parent select, a 5-column icon grid and the 8 color swatches as 44px circles), Recurring expenses (sheet with each rule's title, amount, "Every month · next on SAT, JAN 31", and Pause/Resume + Stop) and Activity.

Below Expenses: an **Import and export** group ("Summary card" with `image`, opening the card preview sheet; "Spreadsheet (CSV)" with `file-spreadsheet`, which shares or downloads at once; "Import from Splitwise" with `file-input`, opening the import sheet; footer "Done on this phone, so both work offline too.") and a **Notifications** group with one row, "Notify me about this group" (`bell`) and a trailing Switch (§7.20). The **summary card sheet** (large detent) shows the image at 4:5 on `--surface-2` ("Making the card…" while drawing), a caption saying what's in it, a secondary "Save image" and the `lg` primary "Share" (just "Save image" without Web Share). The **Splitwise import sheet** (large detent, asks before discarding a loaded file) starts with how to export from Splitwise and an `lg` primary "Choose CSV file" (`file-up`); once a file is read, that becomes a secondary "Choose another file" and the sheet shows the file's counts, a "Who's who" section with a SelectField per person column (members, "(you)" on mine, or "New person: <name>") plus an optional "That's me" toggle chip on each person row, "What will be added" (counts, rows already in the group, new placeholders), a `--positive` line per currency when the balances match Splitwise's totals (a warning callout when they don't), a collapsible list of rows that can't be imported, a caption on how multi-payer rows are rebuilt, and the `lg` primary "Import N rows" ("Nothing new to import", disabled, when there's nothing). Errors use the warning callout.

### 7.9d Payment details (Account)

A **Payment details** group on Account lists my handles (`wallet` icon, label, value) and an accent row "Add IBAN, Revolut, BLIK…". The sheet edits up to five label/value pairs (labels suggest IBAN, Revolut, BLIK, PayPal), with the footer "Optional. Shown next to what people owe you, with one-tap copy: to your groups and on their guest links." Blank rows are dropped, so saving none is fine.

### 7.10 Avatars

- **Sizes:** 24 (stacks), 32 (chips), 40 (rows), 64 (profile). Circles filled with the person's quilt (§2.3) and a centered pale badge holding the initials, weight 700. Badge diameter / initials (one letter, two letters): 18 / 10, 8.5px at 24; 24 / 12, 10px at 32; 30 / 14, 12px at 40; 46 / 22, 18px at 64.
- **Stacks:** overlap by 30%, with a 2px `--bg` ring.
- **Placeholder (ghost) members:** a dashed 1.5px `--text-muted` ring, `--surface-2` fill and muted initials. Their name is followed by "· not joined" in muted text.
- **Dates:** expense and feed dates omit the year inside the current year ("Sat, Jun 14") and include it otherwise ("Sat, Jun 14, 2025").
- **Group miniature:** a rounded-square image (`--r-md` at 40/48/64px, `--r-sm` at 24px). Without a custom photo, render a deterministic 2×2 geometric "Splittr Quilt" derived from `group.id` (no letter overlay) using 12 curated palettes that avoid pure green/red balance semantics. The same quilt renders in the 128px circular crop on the PNG summary card.

### 7.11 Receipt avatar chips (itemized split)

- **Size:** 32px capsule. A 24px avatar sits on the left, followed by the first name.
- **Off:** dashed 1.5px `--border`, muted text, ghost-style avatar.
- **On:** solid 1.5px `--accent` border, `--surface` fill, the person's quilt avatar.
- **Long-press:** opens a quantity stepper. When the quantity is above 1, a badge in `--surface-2` with `--r-sm` shows "2×" before the item name.
- **Proportional lines:** tax, tip and discount rows are visually separated by a hairline and read "Distributed proportionally".

### 7.12 Bottom sheets

- **Shape:** `--surface` with `--r-xl` top corners, a 36×5 grabber in `--border`, and `--scrim` behind.
- **Detents:** medium (fits its content, up to 85%) and large (full height minus `--sheet-top`: 12px, or the top safe area + 22px on phones). A medium sheet whose content overflows can be pulled up from its grabber/header or body to large (live height tracking, commits past 56px or with a flick); from there a slower drag down steps back to medium and a hard flick dismisses. Drag down from the grabber/header or pull down from the top of the sheet body (with dynamic scrim fade, gentle upward rubber-band resistance, and velocity-matched slide-out exit); a scroll that reaches the top of the body and keeps pulling turns into the dismiss drag. Tap the scrim, press Esc, or use Android Back to dismiss; page scrolling is locked behind open sheets. If the form has unsaved input, dismissing asks inside the sheet ("Discard expense?").
- **Receding screen (phones):** while a large sheet is open, the screen behind it shrinks to leave 16px each side, slides down to the top safe area + 10px with 12px corners on black, and peeks above the sheet like an iOS page sheet; it follows the sheet while dragged and springs back on dismiss (360ms sheet curve).
- **Panels:** sheets with pushed panels (Quick Add pickers, Categories → form, expense → History) show a back chevron (`--link`) before the title; panels slide in from the right (28%, with a fade) and back from the left, the title follows, and the body scrolls to the top. Esc and Android Back step back a panel first.
- **Bottom padding:** `--sheet-bottom` (§4.4). The commit button is always the last element. In long, scrolling forms (the full split editor) it is pinned: it sticks flush to the sheet's bottom edge on a `--surface` band that keeps the safe-area padding, with a 16px fade above it over the content scrolling underneath, so it stays in thumb reach.
- **Add button:** hidden while any sheet is open.

### 7.13 Quick Add sheet

Top to bottom (medium-large detent):

1. **Header row:** the `headline` "New expense" on the left; a ghost "Scan receipt" link on the right (shown when OCR is enabled or offline).
2. **Title field:** placeholder "What was it for?". It's optional, defaults to the category name, and never auto-focuses, so the system keyboard stays closed.
3. **Amount:** in `amount-entry`, centred. It shows the group currency symbol, live-updates from the keypad, and supports horizontal swipe across the readout to backspace a digit.
4. **Split hint:** a `caption` muted line showing the exact penny allocation, e.g. "4 people · €16.12–€16.13 each".
5. **Defaults card:** a `--surface-2` card (`--r-lg`) with one column per default: **Paid by** ("Me", a name or "2 people"), **Split** ("Equal · 4", "Just me", or "Exact"/"Percent"/"Shares"/"Items"), **Currency** (the code) and **Date** ("Today", "Yesterday", "Dec 4"). Each column stacks a 22px muted icon (`wallet`, `users`, `coins`, `calendar-days`), a `label` muted caption and the value in `body-strong` with a small `chevron-down`; values truncate, and each button's accessible name carries the full value ("Paid by me", "Evenly · 4", "Currency EUR"). Solo groups drop Paid by and Split. Below a hairline, a full-width **Category** row in the same style: the 22px `tag` icon (the 32px category tile once set), then "Category" in `label` muted over the value ("None" or the category name) in `body-strong` with the small `chevron-down`. Dividers inside the card are 1px `--text` at 14% (plain `--border` disappears on `--surface-2` in dark mode). Each opens a picker panel inside the same sheet with a "‹ Back" link (payer list with "Several people paid", participant checkboxes with "Split unevenly", currency list with the rate field on top, date with Today/Yesterday, a 3-column category grid (tapping the selected tile keeps it and closes the picker) ending in a dashed `+ New` tile for inline category creation plus a *From your other groups* quick-add list ordered by recently used groups). In the category grid, top-level tiles with subcategories show a subtle inline chevron beside the label; tapping assigns the top-level category at once, while touch-and-hold (or right-click / `Shift+Enter` / `ArrowDown`) blurs the sheet behind the scrim and pops open a floating reaction-style popover (`--surface`, `shadow-popover`, gentle spring bloom, Android haptic tick) showing its subcategories and an `Add` tile—supporting both **hold → release → tap** and **hold → drag → release**. Below the card, a ghost "More options" switches the sheet to the full split editor, and a ghost `sm` "Attach photo" adds receipt photos.
6. **Keypad:** 4×3 grid of 52px keys with 8px gaps, `--surface-2`, `--r-md`, 24px / 500 digits.
   - The decimal key follows the locale separator.
   - The decimal key is hidden for 0-decimal currencies, and entry allows 3 decimals for 3-decimal currencies, following the ISO-4217 minor-unit table.
   - Backspace: long-press clears the amount.
   - Digit and decimal keys trigger on `pointerdown` for zero release-delay responsiveness while preserving keyboard activation; each press gives haptic feedback where supported.
7. **Commit:** an `lg` primary "Add expense", disabled until the amount is > 0. On tap, the sheet closes immediately and the new row animates into the feed.
8. **Detent:** Quick Add opens at the large detent so the keypad and commit button are fully visible on phones.
9. **Resumable:** the form is saved on every change and reopens after iOS evicts the app (SPEC §1.5). A photo shared into Splittr from another app opens Quick Add with it attached (and scanned when OCR is on).

**Full split editor** (same sheet, large detent; also used for editing): When editing an existing expense, a ghost `sm` **Cancel** button sits in the sticky sheet header and returns to the open expense detail sheet without saving (asking "Discard changes?" if edited). It opens like Quick Add: the title field ("What was it for?", accessible name "Title"), the amount in `amount-entry` centred and editable with the system keyboard (the currency symbol hugs the digits; the error shows below in `--negative`), the exchange-rate field for foreign currencies ("Exchange rate: 1 USD in EUR", hint "€88.42, locked on the expense. ECB rate of 2026-12-03." or "Your rate."), and the same defaults card with **Currency** and **Date** columns over the **Category** row (each opens its picker panel). **Paid by** collapses to one row while a single person paid evenly (the usual case): the `label` "Paid by" above a `--surface-2` row with the payer's avatar, "Me" or their name, the total muted and a `chevron-down`; tapping it (or "Several people paid" in Quick Add) shows the full section, and it starts collapsed again for each new expense. Expanded, **Paid by** and **Split** are sections whose header row holds the `label` muted title followed by the mode in `body-strong` with a small `chevron-down` ("Split Evenly ⌄"), which opens a small popover menu (`--surface`, hairline border, `shadow-popover`, spring scale-in, a `check` on the current mode) of Evenly/Exact/Percent/Shares (plus Items for Split); the quick chips ("Just me", "Everyone") sit right-aligned on the same row. Below it, a `--surface-2` group has a 52px row per member: 32px avatar (unchanged, so placeholders keep their dashed ring), name with a muted "(you)" (the name turns muted when the member is left out), and on the right: **Evenly** shows the computed amount and a 24px round check (filled `--accent` with a white tick when included, a 1.5px `--text` 32% ring when not), and the whole row toggles the member with a haptic tap; **Exact/Percent** show a `--surface` capsule input with a muted "0" placeholder (Percent adds "%"), where the value is the inclusion (non-zero includes, 0 or empty leaves out, so no checks) and tapping the name focuses the input; **Shares** shows a `--surface` − n + stepper where 0 (muted, − disabled) leaves the member out. Percent/Shares show the computed amount under the name. Switching mode clears typed values: Shares starts included members at 1, Exact/Percent start everyone at 0. Below each group, a `caption` summarises it: "3 people · €18.00 each" for Evenly, "4 shares" for Shares, and for Exact/Percent a 4px progress bar (`--accent`, `--negative` when over) above "€3.00 left to assign" / "5% too much" / "All assigned". After a save attempt the error replaces it in `--negative`. Items mode shows item cards (name, amount, receipt avatar chips per §7.11, remove) with "Add item", then Tax / Tip / Discount fields under "Distributed proportionally". Then one `--surface-2` extras card of rows (20px muted icons, hairlines inset past the icon): **Notes** (`notebook-pen`) is a borderless text field that grows with its text (placeholder "Add a note"); **Repeat** (`repeat`, new expenses only) shows "Next one on Jan 14, 2027" under its label and the cadence on the right as a menu (Never/Weekly/Monthly/Yearly, the same popover as the split mode, opening upward when it would not fit above the pinned commit); **Photos** (`image`) has a `--link` "Add +" while empty, then 64px `--r-md` thumbnails, each with a round remove badge, and a dashed "+" tile (up to 10). Then the `lg` commit ("Save" when editing), pinned to the bottom of the sheet per §7.12.

### 7.14 Toasts

- **Style:** inverse colors (`--text` background, `--bg` text), `--r-md`, 12px 16px padding, `body` text. The action sits right-aligned in `--accent` from the opposite theme (`--toast-action`: `#64A8FF` in light, `#0066CC` in dark).
- **Position:** 12px above the tab bar (or above the safe area when there's no tab bar).
- **Duration:** 5s by default and 8s when there's an Undo action, paused while a finger is on it. Only one toast shows at a time; a new toast replaces the old one.
- **Dismiss:** swipe it down or sideways (past 48px); otherwise it springs back. It leaves with a 180ms fade and slide down. Toasts render outside the app root, so a receding screen never scales them.
- **Copy examples:** "Expense deleted · Undo", "Settlement recorded", "Copied IBAN".

### 7.15 Sync & offline indicator

- **Placement:** a neutral pill in the compact nav bar: `--surface-2` fill, `--text-muted` text, a 6px dot, 12px / 600.
- **States:**
  - "Offline · 3 queued": the dot is `--text-muted`.
  - "Syncing…": while this device's own writes are being pushed. The dot pulses, or stays static under reduced motion. Background pulls never show it.
  - Hidden when synced and online.
- **Conflict:** when a write from this device overwrote someone's newer edit, show a one-time toast "Ana edited this while you were offline. Their version is kept in the history." with a "View" action that opens that entity's history in the activity log.
- **Rejected write:** when the server refuses a queued change, the local copy returns to the server's state and a toast says "A change wasn't saved: …".

### 7.16 iOS "Add to Home Screen" helper

- **When it shows:** only in iOS Safari, not standalone, and not previously dismissed.
- **Where:** an inset card at the top of Groups, using the `--surface` card style.
- **Content:** the app icon, "Install Splittr" (`body-strong`), and "Tap Share, then Add to Home Screen" with the Lucide `share` glyph inline.
- **Dismiss:** a ghost "Not now" action. The dismissal is remembered per device.

### 7.16a Notification offer

- **When it shows:** on Groups, under the install helper, when push works on this device and server, the browser hasn't been asked yet, and the offer wasn't dismissed or notifications turned off here.
- **Content:** a `--surface` inset card: a 36px `--accent-soft` tile with the `bell` icon, "Get notified about expenses" (`body-strong`), a `subhead` muted line saying what triggers them and that any group can be muted, then right-aligned ghost `sm` "Not now" and primary `sm` "Turn on".
- **Turn on** opens the browser's permission prompt from the tap; the card goes away and a toast says "Notifications are on" or, if refused, that they're blocked and can be allowed in settings. **Not now** is remembered per device; Account → Notifications still turns them on later.

### 7.17 Guest View (`/g/:token`)

Guest View uses the same screens with these changes:
- No add button; the tab bar keeps four tabs and no centre slot.
- No swipe actions or edit affordances.
- A neutral banner under the title: an inset `--surface-2` card with the `eye` icon, "View only · shared by Marek".
- The More tab shows members and Appearance only.
- Balances read in the third person ("Ola owes Marek €48.20"), since there is no "you": a **Settle up** list of the simplified transfers per currency, each with the payee's payment details (if they added any) and a copy button ("Copy IBAN of Ana"), then each member's pills ("is owed" / "owes"). Expense rows show the expense's total in place of "you lent / you owe", and there are no photos.

### 7.18 Secret link sheet (invite and guest links)

- Invite and guest links are stored only as hashes, so a new link is shown **once**, in a sheet: a read-only field labelled "Invite link" / "Guest link" (selects all on focus), a hint saying who can use it and for how long, the caption "Save or send it now: for your security, Splittr can't show this link again.", then "Copy link" (secondary) and "Share" (primary, Web Share API). Without Web Share, "Copy link" is the primary.
- **Join screen** (`/invite/:token`): the signed-out frame (brand, large title "Join Lisbon", "Alice invited you · Jun 12–18") with one card: who's already in, then "Are you one of these people?" as a radio list on `--surface-2` (ghost avatars, then "I'm not on the list"), and the primary "Join as Ola". Signed out, the card offers "Create account" and "I have an account" and returns here afterwards.
- **Leave warning:** the leave sheet shows a `--warning-soft` box with `--warning` text when the balance isn't zero ("You still owe $12.00 in this group. Settle up before leaving."), and the destructive button then reads "Leave anyway".

### 7.19 Empty states

- **Layout:** centred in the content area, with a 48px muted Lucide icon, a `title` line, a `subhead` line and one primary or secondary button.
- **Copy examples:**
  - No expenses: "No expenses yet" / "Add the first one with the + button."
  - No groups: "Start a group" / "Split a trip, a flat, or anything shared."

---

### 7.20 Switch

For on/off settings (notifications). A 51×31 capsule: `--accent` track when on, `--surface-2` when off, with a 27px `--surface` thumb and the thumb shadow; the thumb slides 200ms (no motion under reduced motion). It is a `role="switch"` button labelled like its row, with the hit area padded to 44px. Disabled: 40% opacity. **Account → Notifications** has "Notifications on this device" with a footer explaining the state (on; off on this device; blocked in settings; iPhone needs Add to Home Screen; not set up on this server).

## 8. Charts (Recharts)

The Charts tab, top to bottom: a currency SegmentedControl when the group has several currencies (with a caption that they're never added together); a sticky horizontally scrolling **person filter** of 36px avatar capsules (`Everyone`, `You`, then each member by spend) that pins beneath the collapsed nav bar (`glass-bar` when stuck, hidden when only one person has activity); **Summary** (Total spent with the expense count, Spent by me, Paid by me, Net balance with words — or, when filtered to a person, their spent share with `% of group`, paid, and net balance); **Averages** (per expense, per person "Among 3 people in the splits", per day on trips "Day 3 of 7 · you €16.67 / day" — or that person's per-expense and per-day averages with the group daily average for context; footer "Payments between members never count as spending."); then three chart cards: **By category**, **Spend per day** (or per month beyond 92 days) and **By person**. Each card has its `label` header and a ghost `sm` "Show as table" / "Show chart" toggle; under each chart a legend list gives names and values as text. The guest view shows the same (including the person filter with real names) without the "me" rows and series.

- **Colors:** series use the category colors in §2.4. Members use their avatar chart color (§2.3).
- **Person filter:** unselected capsules use `--surface` with a 1px `--border` and `--text-muted` label; the active capsule uses `--accent-soft` with `--on-accent-soft` semibold text and a 1.5px `--accent` border. Tapping a bar or row in **By person** also selects that member (tapping again resets to `Everyone`), highlighting their row with `--accent-soft` + a check icon and dimming other bars to 32% opacity.
- **Gridlines and axes:** horizontal gridlines only, 1px `--border`. Axis text is `caption` in `--text-muted`, with no axis lines.
- **Bars:** By person is a horizontal bar per person in their avatar color, end corners 4px radius, 60% band width; names on the left in `caption` muted.
- **Donut:** 2px `--surface` stroke between slices, starting at 12 o'clock, with a thin ring (`74%`–`92%`) so the centred "Total" (or selected person's name) `label` and total in `amount-chart` (stepping down to `title`/`headline` for long totals) have generous breathing room inside the ring. Subcategories roll up into their parent category slice by default; tapping a slice or legend row with subcategory spend (marked with a trailing chevron) drills down into a subcategory donut and legend with an *All categories* back link, while categories without subcategory spend remain plain rows without a chevron.
- **Daily burn line:** 2px `--accent` monotone line, a 12%-opacity area fill, and an emphasized 5px endpoint dot (with a 2px `--surface` ring) on the last point. In the group view, the personal *spent by me* series is a dashed `--text-muted` line; when filtered to one person, the chart rescales to that person's daily/monthly share in their avatar color (with group totals shown in tooltips and table subtext). Y-axis ticks are compact currency ("$1.2K"); days without spend are plotted as zero. A caption names the biggest day.
- **Motion:** charts animate in briefly; under `prefers-reduced-motion` they don't animate.
- **Tooltips:** `--surface`, `--r-md`, popover shadow, tabular figures.
- **Accessibility:** every chart has a visible legend with names and values. A "Show as table" toggle switches to a plain list, so color is never the only key.
- **Settlements** are never plotted as spend (SPEC §1.3).

---

## 9. PNG summary card

- **Format:** 1080 × 1350 px (4:5), which displays fully in WhatsApp, Signal and iMessage previews. It's drawn on the device with the Canvas 2D API at fixed pixel sizes (`frontend/src/features/exports/card.ts`).
- **Theme:** always light, independent of the device theme, so shared images look consistent. Colors are read from the tokens under the `.theme-light` class in `tokens.css`, never hard-coded.
- **Names:** real display names, never "You": the image is for other people.
- **Layout:**
  1. Blue (`--accent`) header band, 280px tall. It holds the group miniature (custom photo or deterministic Splittr Quilt, 128px circle with a 6px white ring), the group name (64px / 800, white), and the trip dates (28px / 500, white at 80%).
  2. Two stat blocks side by side on `--surface` cards: **Total spent** and **Spent by me**, each with a `label` and the amount at 72px / 800 (shrunk to fit), in the group's current currency; other currencies follow as "+ $120.00" lines at 28px muted.
  3. **Settle up:** up to 5 simplified transfers ("Ola → Marek €48.20") at 32px, with avatars. If there are more, "+2 more in Splittr".
  4. **By category:** a single horizontal stacked bar (48px tall, `--r-full`, 3px `--surface` gaps) with a two-column legend of the top 4 categories plus "Other" and their percentages (main currency; the header adds the code when there are several).
  5. Footer: the Splittr wordmark and the export date, in muted 24px text.
- **Background:** `--bg`, with 48px outer padding.
- **Fonts:** Inter must be loaded from the precached self-hosted files before capture, so the card renders correctly offline.

---

## 10. Motion

| Interaction | Duration | Easing |
| :--- | :--- | :--- |
| Button / key press | 120ms | `ease-out` (scale 0.97; 0.94 for the add button) |
| Toast in/out | 200ms | `ease-out` slide-up + fade |
| Sheet present/dismiss | 360ms | `cubic-bezier(.32,.72,0,1)` (iOS sheet curve) |
| Segmented thumb, tab pill | 200ms | `cubic-bezier(.2,.8,.2,1)` |
| New row inserted | 240ms | height expand + fade from accent-soft highlight |
| Screen recede (behind a large sheet) | 360ms | `cubic-bezier(.32,.72,0,1)` |
| Sheet detent change, panel push/pop | 360ms / 320ms | `cubic-bezier(.32,.72,0,1)` |
| Back swipe settle | 160–320ms (from remaining distance and finger speed) | `cubic-bezier(.2,.8,.2,1)` |
| Tab content switch | 180ms | `cubic-bezier(.2,.8,.2,1)`, 14px toward the tab's side |

- Animate `transform` and `opacity` only.
- Under `prefers-reduced-motion: reduce`, sheets and toasts fade only (150ms), there is no scaling on press, and pulses are static.
- **Haptics:** the Vibration API on Android; on iOS (no Vibration API) the system selection haptic, by toggling a hidden `<input type="checkbox" switch>` (iOS 18+). iOS has one intensity, so patterns become ticks at their pauses, and it fires from taps and releases.

---

## 11. Implementation notes (Tailwind)

1. Define all tokens from §2 and §4 as CSS custom properties in `frontend/src/styles/tokens.css`, following this pattern:
   ```css
   :root { /* light values */ }
   @media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { /* dark values */ color-scheme: dark; } }
   :root[data-theme="dark"] { /* dark values */ color-scheme: dark; }
   ```
2. Expose them to Tailwind as theme colors and radii (e.g. `bg-surface`, `text-muted`, `bg-accent-soft`, `text-link`, `rounded-lg` → `--r-lg`). Components never use Tailwind's default palette (`blue-600`, `gray-100`, …).
3. Ship type styles as component classes or utilities (`text-amount-hero`, `text-label`, …) matching §3.
4. Build shared components in `frontend/src/components/ui/`: `Button`, `Chip`, `SegmentedControl`, `Sheet`, `TabBar`, `AddButton`, `Avatar`, `AvatarStack`, `Amount`, `BalancePill`, `Toast`, `SyncPill`, `ListGroup`, `ListRow`, `ProgressBar`, `Switch`. Screens compose these and never restyle them ad hoc.
5. **`Amount` component:** it takes `minor: bigint | number` (an integer), `currency`, and an optional `signed` / `effect`. It builds the display string from integer minor units with string operations and gets the separators and symbol position from `Intl.NumberFormat(locale, { style: 'currency', currency }).formatToParts`. It must **never** divide by 100 into a float (see AGENTS.md rule 3). It renders uniformly at full size in tabular figures and gives a full accessible label ("owed to you, 86.40 euros").
6. **Mockups:** the approved reference mockups live in the Phase 0 design-directions page (Direction A, "Inset"). Where a mockup and this document disagree, this document wins.
