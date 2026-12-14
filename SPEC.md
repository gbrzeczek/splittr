# Splittr — Product & Technical Specification

A mobile-first, offline-capable, easily installable Progressive Web App (PWA) for splitting expenses across trips, households, and friend groups. Designed to run cleanly and cheaply on a low-power self-hosted server (Core i3, 8 GB RAM) behind Cloudflare Tunnel.

---

## 1. Product Requirements

### 1.1 Groups & Membership
- **Group types:** `trip`, `household`, or `other`.
  - For `trip` groups, users can set optional **trip start and end dates** in group settings ("More").
- **Identity & presentation:** Group name and optional group photo.
- **Default currency:** Defaults to the creator's locale currency at creation time; editable in settings.
- **Default participants:** Configurable default split participants per group (defaults to all active members).
- **Editing:** Any active member can edit the group's settings and add, rename or remove placeholder members; members rename only themselves. Only the owner can delete (soft-delete) or restore a group. When the last owner leaves, the longest-standing remaining account becomes owner.
- **Real users & placeholder ("ghost") friends:**
  - Groups can contain registered users, accountless placeholder friends, or a mix of both. Placeholders are created offline like any other edit.
  - Friends can be invited via **shareable invite links** (`/invite/:token`; primary, zero-email friction, multi-use, valid 14 days) or **email invites** (via Resend; single-use). Group invites add the invitee to a group (and a link can also be made for one placeholder, "Invite Ola", single-use and preselecting that placeholder); **account-level app invites** (*Account → Invite friends*, `GET/POST/DELETE /api/me/invites`) let existing users invite friends to create a Splittr account (satisfying `invite_only` registration) without adding them to a group first. Links are revocable. Because tokens are stored only as hashes, a link is shown once, when created.
  - **People from your other groups (no global user directory):** Users who already share at least one active, non-deleted group with you are searchable locally (offline-first from Dexie) when creating a new group or when linking an unclaimed placeholder member in an existing group. Both actions queue through the sync outbox and are authorized server-side in SQLite (`ShareLiveGroup`), so strangers can never be added, linked, or enumerated.
  - Email invites never block: when `MAIL_DAILY_LIMIT` is reached or sending fails, the inviter gets the link to share instead. Each account can send at most 20 email invites per day.
  - Opening an invite link shows the group, who invited you, and its unclaimed placeholders (signed-out visitors are sent through sign-up or sign-in and back). When an invited user joins, they can **claim an existing placeholder member**: the placeholder's row becomes theirs, so all historical expenses attach to their account. Someone who left earlier gets their old member row back.
- **Read-only Guest View:** Optional secret shareable URL (`/g/:token`) allowing accountless friends to view expenses, summaries, charts, and who they owe—no account required. Any member can create it, make a new one (the old one stops working) or turn it off; deleting the group also ends it. The snapshot carries live expenses, settlements and custom categories plus per-currency balances and simplified transfers computed on the server, and members' optional payment details (shown with one-tap copy so guests can pay). Each member carries an opaque `avatar_seed` (a hash of the account id, or the member id for placeholders) so avatars match the app without exposing ids. Guests see no account ids, attachments, private budgets or link details; the last snapshot is cached on the guest's device so it opens offline.
- **Leaving groups:** Users can leave a group via **soft-leave** (`left_at`). If the user has a non-zero balance (computed from the local ledger), the UI warns them before confirming. Historical splits are always preserved so group ledgers never corrupt. The group disappears from the leaver's devices; rejoining needs an invite link.

### 1.2 Expenses, Splits & Currencies
- **2-Tap Quick Add UX:** Primary FAB opens a mobile bottom sheet focused on the numeric keypad with smart defaults (**Paid by me**, **Split evenly among group default participants**, **Group default currency**, **Today**). Advanced controls sit in collapsible chips/tabs so power features never slow down everyday entry.
- **Flexible splits for BOTH payment and expense:**
  - Who **paid** (single or multi-payer) and who **participated** can each be split by:
    1. **Evenly** (checkboxes — default basic mode)
    2. **Exact values**
    3. **Percentages**
    4. **Shares** (e.g., 2 shares vs. 1 share)
  - Expenses also support an **itemized** split mode (used by receipt scanning or manual item entry).
- **Per-expense multi-currency:**
  - Every expense defaults to the group's default currency, selectable per expense to any ISO-4217 currency.
  - When an expense currency differs from the group default, the exchange rate is auto-filled from cached live rates (fetched several times daily) and remains **manually editable** per expense.
  - The converted amount in the group's base currency (`base_amount_minor`) is locked onto the expense so historical balances never drift unexpectedly, while the UI displays both original and converted amounts.
  - The group's currency can change at any time. New expenses (and recurring occurrences) are counted in the group's current currency; existing expenses and settlements keep the currency they were counted in, including when edited or restored. Balances are therefore kept **per currency** and never converted into each other (§5.2). Settings note this when the group already has money in it.
- **Optional categories & subcategories:** 8 built-in top-level categories (Food, Groceries, Transport, Lodging, Activities, Utilities, Shopping, Other; fixed ids like `food`, seeded on the server) with curated built-in subcategories one level deep (`parent_id`, e.g. `transport:flights`, `food:coffee`). Groups can add custom categories or subcategories (name, icon from a Lucide allowlist, one of the 8 category colors), from *More → Categories* or inline while editing an expense. Custom categories from your other groups can be copied in with one tap. Holding a category opens a popover with its subcategories. Deleting a custom category is a soft delete. New expenses get an offline category suggestion (`frontend/src/features/expenses/autocategorize.ts`) from your expense history, custom category names, then a PL/EN phrase lexicon. It updates live until the user picks or clears a category.
- **Recurring expenses:** Optional weekly/monthly/yearly templates for household expenses (rent, utilities, subscriptions), set up with *Repeat* when adding an expense (the first repeat falls one period after the expense date). The server creates each occurrence on its date (UTC) in an hourly job, created by no account and dated on the occurrence; occurrence *n* is `start + n` periods (months and years clamp to the month's last day). Missed occurrences while the server was down are caught up (at most 24 per rule per run); a new schedule or a resumed rule starts from today. A rule whose template stops validating (e.g. a member was removed) is paused and the change appears in the activity log. Members can pause, resume or stop rules.
- **Attachments:** Users can attach compressed receipt/bill photos to any expense (queued in IndexedDB when offline and uploaded automatically when online). At most 10 per expense, 2 MB each; removing one is a soft delete with Undo.

### 1.3 Settlements & Debt Simplification
- **Record settlements:** Direct payments between two members, explicitly **excluded** from expense totals, personal spend, averages, and expense charts.
- **Settlement fields:** from, to, the amount and currency it was paid in, the currency of the balance it settles (default: the suggestion's currency or the group's), an exchange rate when the two differ (auto-filled from the cached ECB table, editable) which locks the settled amount, date and an optional note. Settlements can be edited, soft-deleted (with Undo) and restored, like expenses, and appear in the expense feed.
- **Simplified debts:** Computes, per currency, the minimal set of transfers needed to settle all group balances. Each suggestion has *Record payment*, which opens a settlement sheet prefilled with its currency; it can be paid in another currency at a rate.
- **Payee payment details:** Users can optionally add up to 5 payment handles on their profile (`[{ label, value }]`, e.g. IBAN, Revolut, BLIK, PayPal; label ≤ 32, value ≤ 80 characters) via `PUT /api/me/payment-info` (online, like other profile edits). They're delivered to members of the account's groups on its member rows (`payment_info`) and shown next to settlement suggestions with one-tap copy. They are also shown on guest links of those groups, and never in audit snapshots. Changing them nudges every group the account belongs to (a sync-only change, not audited).

### 1.4 Summaries, Trip Intelligence, Charts & Exports
All of these are computed on the device from the local ledger (`frontend/src/features/summaries/summary.ts`), so they work offline, in integer minor units (averages divide with rounding half away from zero). Every figure is **per currency**: an expense counts in its `base_currency`, and amounts in different currencies are never added together. Settlements are payments, never spending; they only move the net balance.
- **Summaries:**
  - **Spent by me** *(primary hero metric — sum of my participated shares across live expenses, excluding settlements)*
  - **Total group spend**
  - **Paid by me** *(total cash out of pocket)*
  - **Net balance** *(from the per-currency ledger, payments included)*
  - **Averages** *(per expense; per person = total ÷ people with a non-zero share; per day for trips = total ÷ trip days so far)*
- **Trip Intelligence (trips with a start date):**
  - Daily burn rate (total & *spent by me*) = spend ÷ days elapsed (start → today, capped at the end date; none before the trip starts).
  - Expense feed grouped by trip day ("DAY 3 · SAT, JUN 14") with each day's expense total.
  - Gentle indicator if an expense date falls outside the trip window.
- **Private personal budget:** Optional per-group spending target visible **only** to that user (amount + the currency it counts in, by default the group's), rendered as a progress indicator against *Spent by me* in that currency. Stored in `member_prefs` and synced only to the owner's devices (works offline); other members, guests and the activity log never see it, nor that it changed.
- **Charts** (Recharts, loaded on first visit to the Charts tab and precached): spend by category (donut, rolling subcategories up into their top-level parent by default; tapping a parent slice or row with subcategory spend opens an in-card subcategory drilldown with its own donut, legend, and *All categories* back link, while categories without subcategory spend stay non-interactive), spend over time (daily up to 92 days, else monthly; group line plus my dashed line), and spend by person (each person's share, with what they paid). A sticky person filter (*Everyone*, *You*, or any member; also selectable from *By person*) scopes Summary, Averages, *By category*, and *Spend per day/month* to that person's share while keeping the shared date axis. A currency switch appears when the group has several. The guest view shows the same summaries, person filter, and charts without the "me" figures.
- **Exports (100% client-side, works offline):**
  - **CSV export:** one file (UTF-8 with BOM, CRLF): every live expense with date, title, category (`Parent / Subcategory` for subcategories), original amount/currency, rate, counted amount/currency, payers, split mode, notes and a *paid* and *share* column per member; then a **Payments** table (date, from, to, amount, currency, rate, settled amount and currency, note). Amounts are exact decimals with "." from integer minor units; text cells starting with `= + - @` are prefixed with `'` so spreadsheets don't run them.
  - **PNG summary card:** 1080×1350 image (group header, trip dates, total spend, *spent by me*, simplified settlements with real names, category breakdown rolled up to top-level categories; never the private budget) drawn with the Canvas 2D API, shared with the **Web Share API** (`navigator.share({ files })`) for one-tap sharing to WhatsApp/Signal/iMessage, or downloaded where file sharing isn't available.
- **Splitwise JSON import (client-side, works offline):** from *Account* (one or many groups at once) or a group's *More → Import and export* (`frontend/src/features/imports/splitwise.ts`). It accepts a multi-group bundle (`{ groups: [...] }`) or a single-group `get_expenses` JSON (`{ expenses: [...] }`). CSV is not supported because it only carries net balances. Expenses use the exact `paid_share`/`owed_share` in minor units; payments and debt-consolidation rows become settlements; deleted rows are skipped; unknown categories map to Other. People are matched to you by Splitwise id, otherwise by name to members or known users, otherwise they become placeholders. Re-imports skip existing rows, and the preview checks totals against Splitwise's balances when present. At most 10,000 rows. Everything is queued in one local transaction with `quiet: true` (audited, but no Web Push alerts).

### 1.5 Audit Log, Soft Delete & Notifications
- **Audit log / Activity feed:** Immutable history per group recording creates, edits (with before/after diff), soft deletes, and restores.
- **Soft delete + Undo:** Deleting an expense or settlement soft-deletes it (`deleted_at`) and shows an immediate Undo toast; deleted items remain visible in the audit log and can be restored.
- **Web Push notifications (included, opt-out):**
  - Supported on Android and installed iOS 16.4+ PWAs via VAPID Web Push (iOS Safari tabs have no push; Account explains to add Splittr to the Home Screen).
  - Enabled by default (opt-out): after signing in, Groups shows a card offering notifications (only where push works, the server has keys and the browser hasn't been asked). The browser's permission prompt appears only after its **Turn on** (inside that tap, as iOS/Chrome require), so people know what they're allowing; **Not now** hides the card on that device. Whenever permission is granted the device subscribes and re-registers on every start, unless notifications were turned off on that device (**Account → Notifications**, stored per device). **More → Notifications** mutes one group for the account (`push_muted` in `member_prefs`, synced offline, private).
  - Alerts other active members (never the author, nor muted members) to new and edited expenses (including recurring occurrences, from "Splittr") and recorded payments. The encrypted payload carries data (group, actor, title, amount and the recipient's own share), which the service worker words and formats in the device's locale; tapping opens the group.
  - The app icon badge (Badging API) counts delivered notifications; opening the app clears the badge and the delivered notifications. Android shows a monochrome badge glyph (`icons/badge-96.png`).
  - Subscriptions are stored per session (`push_subscriptions`), so signing out, session rotation or expiry stops a device's pushes. Only `https` endpoints of known push services are accepted (`*.googleapis.com`, `*.push.apple.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`), so the server can't be steered to other hosts. Endpoints that answer `404`/`410` are deleted.
  - Delivery runs in one background goroutine fed by a 64-event queue (dropped when full; the data still syncs). Cleanly disabled when `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` are not set: `GET /api/push/config` answers `{ "enabled": false }` and the app shows notifications as unavailable.
- **Installable PWA polish:**
  - Manifest, icons, offline app shell, safe-area inset handling for notched mobile screens.
  - Dismissible **iOS Safari "Add to Home Screen"** install helper banner (since iOS does not fire `beforeinstallprompt`).
  - **Resume where you left off:** iOS evicts backgrounded home-screen apps, and a relaunch opens `start_url`. The last app screen (group, tab, scroll) is remembered per device (`splittr.lastRoute`) and a standalone launch at `/` within 6 hours resumes it; the open expense editor is saved on every change (`splittr.expenseDraft`, form only, not photos) and reopens. Deep links, auth, invite and guest screens are never resumed.
  - **Manifest integration:** an *Add expense* shortcut (`/?quick-add=1`, Quick Add in the last group), `launch_handler: navigate-existing`, and an Android **share target**: sharing a photo to Splittr POSTs it to `/share-target`, which the service worker parks in Cache Storage and hands to Quick Add (attached, and scanned when OCR is on) in the last group, or in the next group opened. Nothing reaches the server until the expense is saved.

### 1.6 Receipt Scanning
- **Flow:** *Scan receipt* (Quick Add header or Items mode) → OCR extracts title, date, currency, line items with quantities, and tax/tip/discount → an itemized checklist (`SplitSection.tsx`) where each item has member avatar chips (tap to toggle, hold / right-click / Shift+Enter for a quantity stepper) and a live per-person preview.
- **Tax, tip and discounts** are distributed in proportion to each participant's item subtotal. VAT breakdown lines printed after the total are recognized and not counted twice.
- **Server (`backend/internal/ocr`):** no resident OCR process. The server checks the image header (≤ 8000 px / 20 MP), then under a concurrency-1 semaphore preprocesses it (EXIF orientation, resize to ≤ 1800 px, grayscale, contrast stretch) and runs a native OCR CLI as a short-lived subprocess: `ocrs` (default, models bundled in the image) or `RapidOcrOnnx` (`SPLITTR_OCR_ENGINE=rapidocr`), with timeout `SPLITTR_OCR_TIMEOUT_SECONDS` (default 20). Go clusters the returned boxes into rows and pairs descriptions with prices in integer math. Endpoints: `GET /api/ocr/config` (`{ "enabled": false }` without `SPLITTR_OCR_BIN`), `POST /api/groups/:id/ocr/scan`, `POST /api/groups/:id/attachments/:attachmentId/scan`. Rate limit: 20 scans per 15 min per account, active membership required.
- **Offline:** scanning offline attaches the compressed photo straight away; once online, *Scan items* on the expense scans the cached or stored photo.

---

## 2. Architecture

### 2.1 Stack
| Layer | Choice | Why |
| :--- | :--- | :--- |
| **Backend** | Go (`chi`), one static binary with the PWA embedded | Small memory footprint on a shared host |
| **Database** | SQLite (WAL) via `modernc.org/sqlite`, `goose` migrations, `sqlc` queries | No database daemon, no CGO, single-file backups |
| **Frontend** | React + TypeScript + Vite + Tailwind + `vite-plugin-pwa` | Installable SPA with full offline control |
| **Local store** | Dexie (IndexedDB) | The device's source of truth: data, outbox, FX rates, photo blobs |
| **Charts & PNG** | Recharts (lazy-loaded) + Canvas 2D | Work offline, with no server-side rendering |
| **Email** | Resend, capped by `MAIL_DAILY_LIMIT` | Optional: password sign-in and invite links work without email |
| **FX rates** | Frankfurter (ECB), polled every 6 h and cached in SQLite | Synced to clients for offline rate auto-fill |
| **Web Push** | `webpush-go` (VAPID) | No external push service to run |
| **Receipt OCR** | Native CLI run as a subprocess | No resident process |

### 2.2 Repository layout
```text
backend/    Go server (cmd/splittr, internal/: api, auth, db, groups, ledger, ocr, push, …)
frontend/   React PWA (src/: db, ledger, features, components/ui, lib, sw.ts)
shared/     ledger_vectors.json, run by both test suites
deploy/     Production compose file and backup container
docs/       DEPLOY.md
```

---

## 3. Authentication & Security

### 3.1 Sign-in
- **Username (or email) + password**, always available. Passwords are hashed with Argon2id. Email is optional. `SPLITTR_REGISTRATION_MODE` is `invite_only` (the default: an invite is needed, except for the first account), `open` or `closed`.
- **Magic links and password resets** by email: single-use, short-lived, with the token in the URL fragment so it never reaches server logs.
- **Passkeys** (WebAuthn, discoverable) as an optional upgrade. Password and magic link stay available, so no device is locked out.
- **Sessions:** random tokens in `HttpOnly` cookies with a long sliding expiry. Sessions rotate on sign-in, and a password change signs out other sessions.

### 3.2 Abuse protection
- The client IP comes from `CF-Connecting-IP`. This is safe only because the tunnel is the sole way in.
- Auth and public-token endpoints are rate-limited per IP (memory-bounded; IPv6 grouped by `/64`) and answer `429` with `Retry-After`.
- Failed logins lock the account out progressively, and the lockout is stored in SQLite. Unknown usernames lock out the same way. Login errors are generic, timing is equalized, and magic-link requests always answer `202`, so nothing reveals which accounts exist.
- Cross-site requests are refused: `SameSite=Lax`, plus an `Origin` / `Sec-Fetch-Site` check and JSON bodies on writes. Responses carry a strict CSP.
- Group photos and receipts are served only by endpoints that check membership (or a guest token). Non-members get the same `404` as for a group that doesn't exist.
- Every bearer token (session, invite, guest, magic link) is 256-bit random, stored only as a SHA-256 hash, revocable and redacted from logs.

---

## 4. Data Model

The schema lives in `backend/internal/db/migrations`. Invariants:
- Synced entities use client-generated **UUIDv7** ids, so they can be created offline.
- Money is `INTEGER` minor units (`*_minor`) and rates are `fx_rate_micros`. There is no floating-point money anywhere.
- Synced rows carry `version`, `updated_at` and `deleted_at` (soft delete).
- Expenses and settlements lock their `base_currency` and `base_amount_minor` when saved, so balances never drift.

Tables by area:
- **Accounts:** users, sessions, magic links, passkeys, login throttles, mail quota, push subscriptions.
- **Groups:** groups; members (a `NULL` user means a placeholder, `left_at` means they left); private per-account group prefs; group and app invites.
- **Ledger:** categories, expenses (with payers, shares and receipt items), settlements, recurring rules, attachments, FX rates.
- **History:** `audit_events` (immutable before/after snapshots) and `sync_log` (the monotonic `seq` that drives delta pulls).

---

## 5. Local-First Sync & Ledger Math

### 5.1 Sync
1. **Local write:** every change goes to Dexie and to an outbox entry in one transaction. Each account has its own IndexedDB database.
2. **Push** (`POST /api/sync/push`): the server checks membership and payload, recomputes amounts with the ledger, and deduplicates by `mutationId`. It applies each mutation in its own savepoint, so one rejection doesn't sink the batch, records audit and sync-log rows, and returns each result with the server's copy.
3. **Conflicts:** last write wins per entity, in arrival order. The overwritten version stays in the audit log and can be restored, and the client shows a one-time toast. Queued outbox entries are replayed on top of each server copy, so the screen never jumps back.
4. **Pull** (`GET /api/sync/pull?since=<seq>`): returns deltas since the cursor, full snapshots of newly joined groups, the list of groups to keep (others are purged locally) and the FX table when it's newer.
5. **Live nudges:** an SSE stream (`GET /api/events`) tells connected clients to pull. Clients also pull on start, on reconnect and when the app becomes visible.
6. **Photos:** compressed on the device, kept as IndexedDB blobs, and uploaded after the push that created their expense.

Online-only actions are those that mint or check a secret (invite and guest links, joining), plus profile edits, push registration and reading the activity log.

### 5.2 Ledger math
- Implemented twice, in `backend/internal/ledger` and `frontend/src/ledger`. `shared/ledger_vectors.json` is the contract both must pass.
- All values are integers within ±(2^53 − 1), so both languages agree.
- **Rounding:** Largest Remainder. Ties are broken by a hash seeded per expense, so the extra cent doesn't always land on the same person. Every split sums exactly to its total.
- **Split modes:** even, exact, percent (parts per million), shares, and items (by quantity, with tax, tip and discount distributed in proportion to each person's item subtotal).
- **FX:** the base amount is the original amount × rate, rounded half away from zero and locked. Splits are computed in the original currency, then re-allocated onto the locked base amount so they still sum exactly.
- **Balances** are kept per currency and never converted. **Debt simplification** finds the fewest transfers per currency: an exact search up to 12 non-zero balances, greedy above that.

---

## 6. Deployment

One Docker image (`ghcr.io/gbrzeczek/splittr`, built by `.github/workflows/docker.yml` on `v*` tags) runs behind Cloudflare Tunnel on the external `web` network with no published host ports, so `CF-Connecting-IP` can be trusted. Data (SQLite database and media) lives in one volume owned by UID `10001`. `mem_limit` caps the container so an OCR scan can't starve the host. An optional `backup` container takes nightly `VACUUM INTO` snapshots plus media to R2 with restic. Setup, secrets, rollback and restore steps are in [docs/DEPLOY.md](docs/DEPLOY.md).
