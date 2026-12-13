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
  - The group's currency can change at any time. New expenses (and recurring occurrences) are counted in the group's current currency; existing expenses and settlements keep the currency they were counted in, including when edited or restored. Balances are therefore kept **per currency** and never converted into each other (§6). Settings note this when the group already has money in it.
- **Optional categories & subcategories:** Built-in top-level category set (Food, Groceries, Transport, Lodging, Activities, Utilities, Shopping, Other; fixed ids such as `food`, seeded on the server) plus 16 curated built-in subcategories (one level deep via `parent_id`, such as `transport:flights`, `transport:train`, `transport:taxi`, `transport:fuel`, `food:dining`, `food:coffee`, `food:drinks`) and optional custom group categories or subcategories (a name, an icon from a 25-icon Lucide allowlist, one of the 8 category colors, and an optional top-level `parent_id`). Custom categories can be created either from *More → Categories* or directly inline inside the **Assign category** view while adding/editing an expense. Custom categories from your other active groups are surfaced locally from Dexie (offline-first, ordered with categories from recently used groups on top) for one-tap copying into the current group. Subcategories are opt-in: quick-tapping a category selects it immediately, while holding a category opens a floating reaction-style popover with its subcategories and an inline *Add* action (supporting both hold → release → tap and hold → drag → release). Deleting a custom category is a soft delete; expenses keep showing its name. New expenses (and scanned receipts) auto-suggest a category 100% client-side and offline (`frontend/src/features/expenses/autocategorize.ts`) using a 3-tier cascade—local Dexie expense history (recency-weighted, learning overrides, custom categories, and previously used subcategories), active custom category names, and a multilingual (PL/EN) phrase/stem lexicon (top-level built-ins)—updating live until the user manually picks or clears a category.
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
- **Splitwise JSON import (100% client-side, works offline):** Both **account-level** (*Account → Import from Splitwise*, creating one or many groups at once) and **group-level** (*More → Import and export → Import from Splitwise*) read lossless Splitwise JSON exports—either a multi-group bundle (`{ groups: [...] }`) or a raw single-group `/api/v3.0/get_expenses` JSON (`{ expenses: [...] }`)—on the device (`frontend/src/features/imports/splitwise.ts`). Splitwise CSV exports are intentionally not supported because CSV only contains net balances and silently misattributes multi-payer and self-paid expenses. Each expense uses exact `paid_share` and `owed_share` in integer minor units (applying Largest Remainder rounding when Splitwise exports fractional decimals in 0-decimal currencies such as `ISK`); `payment: true` and `creation_method: "debt_consolidation"` rows become settlements, deleted rows are skipped, and categories map to built-ins (unknown → Other). People are matched by Splitwise `current_user` id (to you) and by name (to existing members or known users from your other groups, else placeholders); account-level imports map people once across all selected groups. Group-level re-imports skip rows already in the group, and both previews verify imported totals against Splitwise's `members[].balance` when present. At most 10,000 rows at once. Everything is queued in one local transaction (`quiet: true` so the server sends no Web Push alert per row; still audited).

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

### 1.6 Receipt Scanning (Extra — Zero Python/FastAPI)
- Separate flow: snap or select a receipt photo via **Scan receipt** (in the Quick Add header or Items split mode) → OCR extracts merchant title, date, currency, line items + prices + quantities + tax/tip/discount → interactive checklist (`frontend/src/features/expenses/SplitSection.tsx`) where each line item shows member **avatar chips** (tap to toggle participation, hold / right-click / Shift+Enter to open the quantity stepper for `2× Beer`, plus an *All* toggle and live per-person preview).
- **Tax, tip, and discounts** distribute **proportionally** to each participant's item subtotal (not evenly). European VAT-inclusive breakdown lines printed below `TOTAL` (or when item prices already equal the total) are detected and not double-counted.
- **Zero-Python, 0 MB idle RAM architecture (`backend/internal/ocr`):**
  - No Python/FastAPI daemon. The Go backend validates the image header (MIME and pixel dimensions ≤ 8000 px / 20 MP) before acquiring the concurrency-1 semaphore, then inside the semaphore pre-processes the uploaded image (JPEG EXIF auto-orient, bilinear resize to ≤ 1800 px, grayscale + 2nd–98th percentile contrast normalization) and invokes a **standalone native OCR CLI** (`ocrs` pure-Rust CLI with pre-baked ONNX models bundled in `Dockerfile`, or `RapidOcrOnnx` C++ CLI via `SPLITTR_OCR_ENGINE=rapidocr`) as an **on-demand short-lived subprocess** (`exec.CommandContext`) with a strict configurable timeout (`SPLITTR_OCR_TIMEOUT_SECONDS`, default 20 s).
  - Because the OCR process exits immediately after each scan, **idle RAM stays at 0 MB** while scans complete in ~1–3 seconds on CPU. Without `SPLITTR_OCR_BIN`, `GET /api/ocr/config` answers `{ "enabled": false }` and receipt scanning is cleanly off (manual itemized splits remain available).
  - Go parses the returned `(x, y)` bounding boxes using **spatial horizontal row clustering** (pairing item descriptions on the left with right-aligned prices using integer minor-unit math only, identifying total/subtotal/tax/tip/discount lines and quantities), and returns editable structured items to the UI via `POST /api/groups/:id/ocr/scan` (rate-limited to 20 scans / 15 min per account; active membership required).
  - **Offline flow:** When offline, tapping **Scan receipt** still compresses and attaches the receipt photo to the expense immediately; once back online, opening the expense and tapping **Scan items** scans either the cached local blob or the stored attachment (`POST /api/groups/:id/attachments/:attachmentId/scan`) and opens the interactive itemized editor.

---

## 2. Architecture & Tech Stack

### 2.1 Stack Decisions
| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Backend** | **Go 1.26** (`net/http` + `chi`), single static binary | ~15–35 MB idle RAM; embeds built PWA assets via `//go:embed` (build tag `embedui`). |
| **Database** | **SQLite (WAL mode)** via `modernc.org/sqlite` (pure Go, zero CGO) + `sqlc` + `goose` | Zero extra DB daemon RAM, trivial cross-compilation (`CGO_ENABLED=0`), single-file atomic backups. |
| **Frontend (PWA)** | **React + TypeScript + Vite + Tailwind CSS + `vite-plugin-pwa`** | Client-side SPA gives full offline control and snappy mobile navigation. |
| **Local Store** | **Dexie.js (IndexedDB)** | Local source of truth for offline reads, writes, pending outbox mutations, cached FX rates, and offline photo blobs. |
| **Charts & PNG Export** | **Recharts** (lazy-loaded) + **Canvas 2D** for the PNG card | Touch-friendly, works completely offline; the card renders the same in iOS Safari with no extra dependency. |
| **Email** | **Resend** HTTP API (minimal Go client) | Used for optional magic links, password resets, and explicit email invites; guarded by `MAIL_DAILY_LIMIT` (default `90`) to stay safely within Resend's per-account free tier (100/day, 3,000/mo). |
| **FX Rates** | **Frankfurter API** (ECB, free, no key) | Polled by a Go background goroutine every 6 hours (`SPLITTR_FX_URL`, `off` disables it), cached in SQLite, synced to clients for offline entry. |
| **Web Push** | **`webpush-go`** (VAPID) | Pure Go, zero external services. |
| **Receipt OCR** | On-demand native CLI (`RapidOcrOnnx` / `ocrs`) invoked from Go | 0 MB idle RAM, no Python runtime, ~1–3s CPU scan. |

### 2.2 Repository Layout
```text
splittr/
├── backend/
│   ├── cmd/splittr/main.go        # HTTP server, background jobs
│   ├── sqlc.yaml                  # sqlc config (queries → internal/db/dbq)
│   ├── internal/
│   │   ├── api/                   # Handlers, middleware, rate limiter, SSE hub
│   │   ├── auth/                  # Argon2id passwords, magic links & resets, Passkeys, sessions, lockouts
│   │   ├── config/                # Environment configuration (see .env.example)
│   │   ├── db/                    # SQLite setup, migrations/, queries/, sqlc generated dbq/
│   │   ├── ledger/                # Integer split math & debt simplification
│   │   ├── logx/                  # Log helpers (bearer-token redaction)
│   │   ├── mail/                  # Resend client + persistent daily quota
│   │   ├── web/                   # SPA file server; embeds frontend/dist with -tags embedui
│   │   ├── groups/                # Groups, members, invites, guest links, photos; outbox push, delta pull, audit + sync log
│   │   ├── fx/                    # Frankfurter cron fetcher & rate cache
│   │   ├── ocr/                   # Image preprocess + native OCR CLI runner + row parser
│   │   ├── push/                  # VAPID Web Push dispatcher
│   │   └── storage/               # Authorized local filesystem storage for media/receipts
│   └── go.mod
├── frontend/
│   ├── src/
│   │   ├── db/                    # Dexie.js schema (one database per account), outbox mutations, sync engine
│   │   ├── ledger/                # TS mirror of integer split math & debt simplification
│   │   ├── features/              # auth, account, groups, expenses, receipts, summaries, charts, exports, imports
│   │   ├── components/            # ui/ design-system components, iOS install helper
│   │   ├── lib/                   # API client, money formatting, theme, locale helpers
│   │   ├── styles/                # tokens.css (DESIGN.md tokens) + Tailwind theme
│   │   └── sw.ts                  # Workbox service worker, Push handler, app badge, share target
│   └── package.json
├── shared/
│   └── ledger_vectors.json        # Golden test vectors run by both `go test` and `vitest`
├── deploy/
│   └── docker-compose.yml         # Production compose joining external `web` network
├── .github/workflows/
│   ├── ci.yml                     # Go tests, TS typecheck/unit tests, ledger parity check
│   └── docker.yml                 # Build/push GHCR image + Tailscale SSH deploy
├── Dockerfile                     # Multi-stage: Node build -> Go static build -> slim runtime + OCR CLI
├── Makefile                       # dev, test, build, sqlc tasks
├── .env.example                   # Documented server configuration
├── SPEC.md                        # This document
├── DESIGN.md                      # Phase 0 design system ("Inset")
└── AGENTS.md                      # Agent & contributor rules
```

---

## 3. Authentication & Security

### 3.1 Supported Sign-In Methods
1. **Username (or Email) + Password** *(always available, zero email quota required)*
   - **Registration mode (`SPLITTR_REGISTRATION_MODE`):** Defaults to `invite_only` (on an empty database, the first account bootstraps the instance without an invite; once at least one account exists, `POST /api/auth/register` requires an active, unrevoked, unexpired group or app `invite_token`, validated before uniqueness checks or password hashing; app invites are consumed atomically inside the registration transaction). May also be set to `open` (anyone can register without an invite) or `closed` (disables new sign-ups and app-invite creation altogether). Existing accounts are always unaffected. `GET /api/auth/config` reports `{ "registration_mode": "open" | "invite_only" | "closed", "invite_only": bool }` so the auth screens adapt accordingly.
   - Email is optional at signup; attaching an email enables magic links, password resets, and email invites.
   - Passwords hashed with **Argon2id** (`golang.org/x/crypto/argon2`, OWASP parameters m=19 MiB, t=2, p=1, 16-byte random salt, constant-time verification, PHC string format). At most 2 hashes run concurrently (honoring request context cancellation) to cap memory.
   - Usernames: 3–32 characters `[a-z0-9_.-]`, case-insensitive (stored lower-case). Display names: whitespace-collapsed single-line strings ≤ 64 characters. Passwords: 8–256 characters.
2. **Email Magic Link (via Resend)** *(for accounts with an email address)*
   - Single-use 256-bit random tokens stored as SHA-256 hashes with 15-minute expiry.
   - The token travels in the URL **fragment** (`/auth/magic#token=…`), which browsers never send to servers or in `Referer`; the app reads it, removes it from the address bar, and POSTs it to `/api/auth/magic-link/verify`.
   - Requests always answer `202` the same way and email is sent in the background, guarded by a per-account cooldown (1 email / 60 s, max 3 / 15 min), so responses and timing don't reveal which emails have accounts and knowing an email cannot flood a user's inbox or drain `MAIL_DAILY_LIMIT`.
   - **Password reset** uses the same mechanism with purpose `reset` (`/auth/reset#token=…`); confirming sets the new password, signs out every session and clears the account's lockout.
   - In local dev without `RESEND_API_KEY`, emails print cleanly to stdout.
3. **Passkeys (WebAuthn)** *(optional account upgrade)*
   - Supported natively on modern Android/Chrome (Android 9+ with Google Play Services), iOS 16+/Safari, macOS, and Windows 11.
   - Kept optional alongside password & magic link so de-Googled Android devices or older browsers are never locked out.
   - Implemented with `go-webauthn`: discoverable credentials (usernameless "Sign in with a passkey"), relying party = the host of `SPLITTR_BASE_URL`. Ceremony state lives in SQLite (`webauthn_ceremonies`), referenced by a 5-minute `HttpOnly` cookie holding a random token (stored hashed); each ceremony is single-use. The last passkey can't be removed from an account with no password and no email.

### 3.2 Brute-Force & Abuse Protection
Because the server runs behind Cloudflare Tunnel, real client IPs are read from `CF-Connecting-IP` (only trusted because the container publishes no host ports and is reachable solely through the tunnel).
- **Per-IP & per-account rate limiting:** Memory-bounded in-memory sliding-window counters (capped at 16,384 keys with sweep + oldest-entry eviction; IPv6 addresses normalized to `/64` prefixes): 10 requests / 15 min per IP for each auth endpoint group (register, login, magic-link request, link verification, passkey login), 10 requests / 15 min per account for `POST /api/auth/password`, and 60 requests / 15 min per IP for the public token endpoints `/api/guest/*` and `/api/invites/*` (a guest view load is two requests; the 256-bit tokens can't be guessed, so this limit is about abuse, not brute force). Exceeding it returns `429` with `Retry-After`.
- **Per-account progressive backoff & lockout (SQLite-persisted):** Consecutive failures are tracked in `login_throttles`, keyed by user id for existing accounts and by the normalized identifier for unknown ones, so unknown usernames lock out exactly like real ones. Cooldowns: 5 failures → 5 min, 10 → 15 min, 15+ → 60 min. While locked, login returns `429 locked` without checking the password. Success (or a password reset) clears the counter; idle counters are swept after 24 h.
- **Anti-enumeration & timing equalization:** Login always returns a generic `"Invalid credentials"` error and verifies against a dummy Argon2id hash when the account does not exist or has no password.
- **Session management:** 256-bit random tokens in `HttpOnly`, `SameSite=Lax` cookies (`__Host-splittr_session` with `Secure` over https); stored as SHA-256 hashes in SQLite with a 1-year (365-day) sliding expiry (refreshed at most hourly, re-issuing the session cookie with a fresh 1-year `Max-Age` whenever the server slides expiry forward). Sessions rotate on every sign-in; a password change signs out all other sessions and rotates the current one; *"Sign out all devices"* deletes them all.
- **Cross-site request protection:** On top of `SameSite=Lax`, state-changing `/api` requests must carry a matching `Origin` (or a non-cross-site `Sec-Fetch-Site`) and a JSON body (the exceptions are the binary image uploads, the group photo `PUT /api/groups/:id/photo` and receipt attachments `PUT /api/groups/:id/expenses/:expenseId/attachments/:attachmentId`, which must be JPEG, PNG or WebP images; the bytes are sniffed, max 2 MB). Responses set a strict CSP (`script-src 'self'`), `X-Frame-Options: DENY`, `nosniff` and, over https, HSTS.
- **Authorized media serving:** Group photos and receipt attachments are **never** served as public static files; every file request verifies active group membership (or valid guest token) in SQLite, and is served with a sandboxing CSP. Non-members get the same `404` for a group that exists and one that doesn't, on every group endpoint and in sync.
- **Bearer token hygiene:** Invite tokens and guest-view tokens use 256-bit cryptographic randomness, are stored hashed (SHA-256), are revocable, and are redacted from server logs (`/api/guest/…`, `/api/invites/…`, `/g/…`, `/invite/…`).

---

## 4. Data Model (SQLite WAL)

**Invariants:**
- All primary keys for synced entities are client-generated **UUIDv7** (sortable, safe to mint offline).
- All monetary values are `INTEGER` minor units (`*_minor`), paired with an ISO-4217 minor-unit scale table (`0` for JPY/KRW, `2` for EUR/USD/PLN, `3` for KWD). **No floating-point money math anywhere.**
- Exchange rates are stored as `fx_rate_micros INTEGER` (`1.000000 = 1_000_000`).
- Every synced entity carries `version INTEGER`, `updated_at INTEGER` (unix ms), and `deleted_at INTEGER NULL` (soft delete).

### Core Tables
- **`users`**: `id`, `username` (unique, case-insensitive), `email` (nullable, unique when set), `password_hash` (nullable if magic-link-only), `name`, `avatar_path`, `default_currency`, `payment_info_json`, `webauthn_handle` (random 32-byte WebAuthn user handle), `created_at`, `updated_at`.
- **`login_throttles`**: `key` (`u:<user id>` or `i:<identifier>`), `failed_count`, `locked_until`, `updated_at`.
- **`sessions`**: `id`, `token_hash`, `user_id`, `user_agent`, `created_at`, `last_seen_at`, `expires_at`.
- **`magic_links`**: `id`, `token_hash`, `user_id`, `purpose` (`login` | `reset`), `created_at`, `expires_at`, `used_at`.
- **`passkeys`**: `id`, `user_id`, `credential_id`, `credential_json`, `name`, `created_at`, `last_used_at`.
- **`webauthn_ceremonies`**: `token_hash`, `user_id`, `kind` (`register` | `login`), `session_json`, `expires_at`.
- **`mail_quota`**: `day` (UTC), `sent` — persistent `MAIL_DAILY_LIMIT` counter.
- **`push_subscriptions`**: `id`, `user_id`, `session_id` (*cascade-deleted with the session*), `endpoint` (unique), `p256dh`, `auth`, `created_at`, `last_used_at`.
- **`groups`**: `id`, `name`, `kind` (`trip` | `household` | `other`), `photo_path`, `default_currency`, `trip_start_date`, `trip_end_date` (`YYYY-MM-DD`, trips only), `default_split_member_ids_json` (`[]` = all active members), `guest_token_hash`, `guest_shared_by`, `created_by`, `created_at`, `version`, `updated_at`, `deleted_at`.
- **`group_members`**: `id`, `group_id`, `user_id` (*NULL for placeholder friends*), `display_name`, `role` (`owner` | `member`), `joined_at`, `left_at` (*soft-leave*), `version`, `updated_at`, `deleted_at`.
- **`member_prefs`**: `(user_id, group_id)`, `personal_budget_minor`, `personal_budget_currency`, `push_muted`, `version`, `updated_at` — one account's private settings for a group, never shown to anyone else.
- **`group_invites`**: `id`, `group_id`, `token_hash`, `email` (*optional*), `claim_member_id` (*optional*), `max_uses` (*NULL = unlimited*), `uses`, `created_by`, `created_at`, `expires_at`, `accepted_by` / `accepted_at` (*most recent*), `revoked_at`.
- **`app_invites`**: `id`, `token_hash`, `email` (*optional*), `max_uses` (*NULL = unlimited; 1 for email invites*), `uses`, `created_by`, `created_at`, `expires_at`, `accepted_by` / `accepted_at` (*most recent*), `revoked_at`.
- **`categories`**: `id`, `group_id` (*NULL for built-ins, which have fixed ids*), `parent_id` (*nullable FK to a top-level category, enforcing 1-level nesting*), `name`, `icon`, `color`, `created_by`, `version`, `updated_at`, `deleted_at`.
- **`expenses`**: `id`, `group_id`, `title`, `notes`, `category_id`, `expense_date`, `original_amount_minor`, `original_currency`, `fx_rate_micros`, `base_currency` (*the group's currency when the expense was added; kept for its lifetime*), `base_amount_minor`, `payer_split_mode`, `expense_split_mode`, `recurring_rule_id` (*set when a rule created it*), `created_by` (*NULL for recurring*), `created_at`, `version`, `updated_at`, `deleted_at`.
- **`expense_payers` / `expense_shares`**: `(expense_id, member_id, position, input_value, amount_minor)`. `input_value` is the split input (minor units, ppm or shares; 0 for even); `amount_minor` is the computed base-currency amount.
- **`expense_receipt_items`**: `(expense_id, id)`, `position`, `name`, `amount_minor` (*original currency*), `item_type` (`item` | `tax` | `tip` | `discount`), `member_weights_json` (`[{ member_id, input }]` quantities, items only).
- **`attachments`**: `id`, `group_id`, `expense_id`, `storage_path`, `mime_type`, `size_bytes`, `uploaded_by`, `created_at`, `version`, `updated_at`, `deleted_at`.
- **`settlements`**: `id`, `group_id`, `from_member_id`, `to_member_id`, `original_amount_minor`, `original_currency` (*what was paid*), `fx_rate_micros`, `base_currency` (*the balance it settles*), `base_amount_minor` (*locked, counted in balances*), `note`, `settled_at` (`YYYY-MM-DD`), `created_by`, `created_at`, `version`, `updated_at`, `deleted_at`.
- **`recurring_rules`**: `id`, `group_id`, `template_json` (*the expense's editable fields without a date*), `cadence` (`weekly` | `monthly` | `yearly`), `start_date`, `occurrences`, `next_run_date`, `active`, `created_by`, `created_at`, `version`, `updated_at`, `deleted_at`.
- **`fx_rates`**: `(base_currency, quote_currency, rate_micros, rate_date, fetched_at)`; the base is always `EUR` (ECB).
- **`audit_events`**: `seq INTEGER PRIMARY KEY AUTOINCREMENT`, `group_id`, `entity_type`, `entity_id`, `action` (`create` | `update` | `delete` | `restore`), `actor_user_id`, `before_json`, `after_json`, `created_at`.
- **`sync_log`**: `seq INTEGER PRIMARY KEY AUTOINCREMENT`, `group_id`, `entity_type`, `entity_id`, `mutation_id TEXT UNIQUE` (*NULL for server-originated changes such as joins and photos*), `actor_user_id`, `created_at`, `user_id`. `user_id` is set for private changes (`member_prefs`): only that account's pulls and SSE nudges include them, and they are never audited.

---

## 5. Local-First Sync & Deterministic Ledger Math

### 5.1 Sync Protocol
1. **Local write:** UI writes immediately to Dexie.js and appends `{ mutationId, entityType, entityId, op, baseVersion, payload }` to `outbox` in the same transaction. Each account has its own IndexedDB database (`splittr-<user id>`); signing out on purpose deletes it (an expired session keeps it, so queued changes survive signing back in).
   - Synced entities: `group` (`create` | `update` | `delete` | `restore`); `group_member` (`create` = placeholder, `update` = rename or `{ left: true }`, `delete` = remove a placeholder, refused with `in_use` while the placeholder appears in any expense, deleted ones included, or settlement); `expense`, `settlement`, `category` (custom only) and `recurring_rule` (`create` | `update` | `delete` | `restore`); `attachment` (`delete` | `restore`; created by uploading, see 5); `member_prefs` (`update` only, entity id = the group id, payload `{ personal_budget: { amount_minor, currency } | null, push_muted }`), always the caller's own settings in a group they belong to. Updates are **partial patches**: only changed fields are sent. Expense edits that touch the amount, currency, rate, modes, payers, shares or items send all of those together, so the server never merges halves of two splits.
   - Expense and settlement creates may carry `quiet: true` (imports), which skips their Web Push alerts. Expense creates carry `base_currency` (the group currency the client computed with, or for imports the row's own currency), which the server keeps even if the group's currency changed meanwhile; edits and restores keep the expense's own currency. Settlement creates carry `original_currency`, `base_currency` and `fx_rate_micros`; the server recomputes `base_amount_minor`. The server validates every expense (members of the group, category of the group, split inputs) and recomputes it with the ledger; clients compute the same amounts locally with the TS ledger for instant offline display.
   - Online-only actions (they need the server to mint or check a secret, or are reads of history): invite links, guest links, joining, group photo upload, profile edits (including payment details), registering a device for Web Push (`PUT`/`DELETE /api/push/subscription`) and the activity log (`GET /api/groups/:id/activity?before=<seq>&limit=<n>`, newest first, 100 max; the first page is cached on the device so it opens offline).
2. **Idempotent push (`POST /api/sync/push`, ≤ 100 mutations):** Flushes outbox when online. Server validates membership and payload, deduplicates by `mutationId` (a repeated id returns `duplicate`; another account's id is rejected), applies the batch in a single SQLite transaction with a savepoint per mutation (so one rejection doesn't affect the rest), records `audit_events` + `sync_log`, and returns per mutation `applied` | `duplicate` | `rejected` plus the entity's current server state (`null` when gone or not visible), which the client stores.
   - **Conflict resolution:** Entity-level last-write-wins in server arrival order, with full before/after snapshots stored in `audit_events` so overwritten edits are never lost and can be restored. When `baseVersion` is older than the server's and the newer version came from someone else, the result carries `conflict: { by }` and the client shows a one-time toast.
   - **Rebase:** whenever a server copy arrives, the client replays the outbox entries still queued for that entity on top, so the screen never jumps back mid-sync.
3. **Delta pull (`GET /api/sync/pull?since=<seq>`):** Returns the latest state of every entity changed since `seq` in the user's groups (soft-deleted included), the next cursor (`has_more` pages at 1,000 entities), and `group_ids`: every group the user belongs to. Groups the user joined after `since` arrive as full snapshots; local groups not in `group_ids` are purged (except unsynced local creations). Full group snapshots include expenses, settlements, custom categories, recurring rules, attachment metadata and the caller's own `member_prefs`. The client sends `fx=<fetched_at>` of its cached rate table; when the server's table is newer, the response carries `fx: { base: "EUR", date, fetched_at, rates: { CODE: micros } }`, which the client stores for offline rate auto-fill.
4. **Live nudges (`GET /api/events`):** SSE endpoint pushes `event: change` with `{ group_id, seq }` (no data) to active members (and to someone who just left) so connected clients immediately pull. Keep-alive every 25 s, session re-checked every 5 min, at most 8 streams per account. Clients also pull on start, reconnect and when the app becomes visible, retrying with backoff (5–60 s) when offline.
5. **Offline attachments:** Compressed client-side (longest side ≤ 1600 px) to WebP (~150–300 KB; JPEG where the browser can't encode WebP), stored as blobs in IndexedDB, and uploaded by the sync engine after each push (so the expense exists on the server) with `PUT /api/groups/:id/expenses/:expenseId/attachments/:attachmentId` (client UUIDv7 id; idempotent, so a retried upload returns the stored attachment). A refused upload (expense deleted, too many photos) drops the local copy with a toast. Images are served only by `GET /api/groups/:id/attachments/:attachmentId` for active members (same `404` for outsiders) with a sandboxing CSP, and cached as blobs so they open offline. The guest view shows no attachments. Group photos are resized on the device to a 512 px JPEG, uploaded online, and cached as blobs in IndexedDB so they render offline.

### 5.2 Deterministic Ledger Math
- **Range:** amounts, weights and inputs are integers within ±(2^53 − 1) (JavaScript's safe range) so both languages agree; intermediate products use 128-bit/BigInt math.
- **Penny remainder allocation:** Largest Remainder Method (Hamilton): each member gets `floor(total × weight / Σweights)`; leftover units go one each to the largest remainders. Equal remainders are ordered by 32-bit FNV-1a of `seed + "\0" + member_id`, then by member id, so the rounded-up member varies by expense. Negative totals allocate the magnitude and negate. Every split sums exactly to its total.
- **Split modes** (for payers and participants): `even` (equal weights), `exact` (minor units; must sum to the total), `percent` (parts per million, 100% = 1,000,000; must sum to exactly 1,000,000), `shares` (integer weights). `items` (participants only): each item is allocated by member quantity, then the net adjustment (tax + tip − discount) is allocated in proportion to each member's item subtotal; the result must equal the expense amount.
- **Seeds:** `<expense_id>:payers`, `<expense_id>:shares`, `<expense_id>:shares:<item_id>`, `<expense_id>:shares:adj`.
- **Rate auto-fill:** cross rates come from the cached EUR table: `rate(from→to) = round_half_away_from_zero(rate_EUR→to × 10^6 / rate_EUR→from)` in micros (`CrossRate`, covered by the shared vectors). The user can overwrite the rate; whatever rate is saved locks the base amount.
- **Multi-currency:** `base_amount_minor = round_half_away_from_zero(original × fx_rate_micros × 10^base_scale / (10^6 × 10^original_scale))`, using the ISO-4217 minor-unit table. Splits are computed in the original currency (where exact inputs are entered), then the locked base amount is re-allocated with the original-currency amounts as weights (seeds `…:payers:base`, `…:shares:base`), so base splits sum exactly to `base_amount_minor`.
- **Per-currency balances:** expenses and settlements are grouped by `base_currency` (`SettleUp` / `settleUp`, covered by the shared vectors); each currency is balanced and simplified on its own, and only currencies with a non-zero balance are returned.
- **Debt simplification:** Computes net balances (`paid - share + settlements_paid - settlements_received`). With ≤ 12 non-zero balances, a bitmask DP finds the maximum partition into zero-sum subsets (minimising transfers); each subset, or the whole set above 12, is settled greedily (largest creditor paid by largest debtor, ties by member id).
- **Cross-language parity:** Both Go (`backend/internal/ledger`) and TypeScript (`frontend/src/ledger`) must pass the exact same `shared/ledger_vectors.json` test suite (hand-calculated expectations) plus randomized invariant checks.

---

## 6. Deployment (Self-Hosted Server + Cloudflare Tunnel)

Follows the established server pattern from `HeartfeltMessages` and `sheetsolver`:
- **Image build & registry:** `.github/workflows/docker.yml` builds the multi-stage Docker image and pushes to `ghcr.io/gbrzeczek/splittr` (triggered on `v*` tags / manual dispatch).
- **Automated deploy:** GitHub Actions joins the private tailnet via `tailscale/github-action@v3` (`tag:ci`), copies `deploy/docker-compose.yml` to `/srv/splittr`, writes runtime secrets from the GitHub `production` environment to `/srv/splittr/.env.app` (mode `600`) over SSH stdin, and runs `docker compose pull && docker compose up -d`.
- **Web Push keys:** `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (a `mailto:` or https contact; defaults to `SPLITTR_BASE_URL`) are runtime app secrets in the `production` environment, written to `.env.app`. Generate a pair once with `splittr vapid-keys`; rotating it makes every device subscribe again on its next start. Without them the server runs with push off.
- **Networking & TLS:**
  - **No host ports published.** The `splittr` container joins the external Docker network `web` (`external: true`) alongside the server's existing `cloudflared` container, which routes HTTPS traffic from the public domain to `http://splittr:8080`.
  - Reads visitor IP from `CF-Connecting-IP` (`SPLITTR_CLIENT_IP_HEADER=CF-Connecting-IP`).
- **Persistence & backups:**
  - Single named volume (or bind volume) storing the SQLite database (`/var/lib/splittr/db/splittr.db`) and uploaded media (`/var/lib/splittr/media`), owned by non-root UID `10001`.
  - Scheduled online SQLite backups (`VACUUM INTO`) + media backup (optional encrypted R2 backup container following `HeartfeltMessages/deploy/backup`, configured via server-only `.env`).
- **Resource limits:** `mem_limit: 512m` (or `1g` with OCR enabled) so a runaway OCR scan can never starve other services on the 8 GB host.

---

## 7. Phased Roadmap

### Phase 0 — Design System *(complete)*
- Establish visual direction, color palette (light & dark mode), typography, spacing, iconography, mobile navigation ergonomics, Quick Add bottom sheet layout, receipt avatar-chip patterns, and PNG summary card styling.
- **Exit criterion:** Approved `DESIGN.md` committed to the repository.

### Phase 1 — Repo Scaffold, Auth, PWA Shell & Ledger Core *(complete)*
- Scaffold Go backend (`chi`, `modernc.org/sqlite`, `goose`, `sqlc`) and Vite + React + Tailwind + `vite-plugin-pwa` frontend applying `DESIGN.md`.
- Implement full Auth: Username/Email + Password (Argon2id + layered brute-force protection), Resend magic links (with dev stdout fallback & daily quota guard), Passkeys (WebAuthn), and session management.
- Implement mobile shell + dismissible iOS Safari "Add to Home Screen" helper.
- Implement deterministic ledger engine in Go & TypeScript passing `shared/ledger_vectors.json`.

### Phase 2 — Groups, Ghost Members, Invites & Local-First Sync *(complete)*
- Group CRUD (kind, trip dates, photo, locale-detected default currency, default split participants).
- Ghost members, shareable invite links + Resend email invites, ghost-member claiming on join, soft-leave with non-zero balance warning.
- Dexie.js local store, outbox push, delta pull, SSE live updates, and Read-Only Guest View (`/g/:token`).

### Phase 3 — Expenses, Multi-Payer, FX, Settlements & Audit Log *(complete)*
- 2-tap Quick Add sheet + full split modes (`even`, `exact`, `percent`, `shares`) for both payers and participants.
- Frankfurter FX cron + per-expense currency/rate override (offline cached).
- Categories, settlements, simplified debts (with payee payment info), recurring expenses.
- Offline-queued compressed photo attachments, Activity/Audit Log, and Soft Delete with Undo toast.

### Phase 4 — Summaries, Trip Intelligence, Charts, Exports & Web Push *(complete)*
- Summaries (*Spent by me* hero metric, Total, Paid by me, Net balance, Averages), Trip Intelligence (daily burn rate, day-grouped feed, out-of-range warnings), and private personal budget.
- Recharts visualizations.
- Offline client-side CSV export & shareable PNG summary card (Web Share API).
- Offline client-side Splitwise CSV import (column matching, placeholders, balance-exact split rebuild, re-import skips duplicates).
- Opt-out Web Push notifications (VAPID) for Android & iOS 16.4+ PWAs, with per-device disable and per-group mute controls.

### Phase 5 — Zero-Python Receipt Scanning & Production Deploy *(complete)*
- Integrated on-demand native OCR CLI (`ocrs` pure-Rust CLI with pre-baked ONNX models bundled in `Dockerfile`, plus `RapidOcrOnnx` adapter) + Go EXIF/resize/contrast pre-processing & spatial horizontal row parser (`backend/internal/ocr`), exposed via authenticated group-scoped `GET /api/ocr/config`, `POST /api/groups/:id/ocr/scan`, and `POST /api/groups/:id/attachments/:attachmentId/scan`.
- Interactive itemized receipt UI: Quick Add **Scan receipt** header action, offline snap-and-attach + online **Scan items** on existing expense photos, member avatar chips with tap-to-toggle and long-press/keyboard quantity stepper (`2×` badges), *All* toggle, live total reconciliation, and proportional tax/tip/discount preview.
- Production multi-stage `Dockerfile` (UID 10001, embedded PWA, static Go binary, `ocrs` + ONNX models, native `splittr healthcheck`), `deploy/docker-compose.yml` (external `web` network + Cloudflare Tunnel, `mem_limit: 1g`, optional `backup` profile), `deploy/backup/` (online SQLite `VACUUM INTO` + media encrypted with `restic` to R2), `.github/workflows/ci.yml`, `.github/workflows/docker.yml` (GHCR push + Tailscale SSH deploy writing `.env.app`), and [docs/DEPLOY.md](docs/DEPLOY.md) runbook.
