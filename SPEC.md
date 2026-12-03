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
- **Real users & placeholder ("ghost") friends:**
  - Groups can contain registered users, accountless placeholder friends, or a mix of both.
  - Friends can be invited via **shareable invite links** (primary, zero-email friction) or **email invites** (via Resend).
  - When an invited user joins, they can **claim an existing placeholder member** so all historical expenses seamlessly attach to their account.
- **Read-only Guest View:** Optional secret shareable URL (`/g/:token`, revocable/rotatable) allowing accountless friends to view expenses, summaries, charts, and who they owe—no account required.
- **Leaving groups:** Users can leave a group via **soft-leave** (`left_at`). If the user has a non-zero balance, the UI warns them before confirming. Historical splits are always preserved so group ledgers never corrupt.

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
- **Optional categories:** Built-in category set (Food, Groceries, Transport, Lodging, Activities, Utilities, Shopping, Other) plus optional custom group categories.
- **Recurring expenses:** Optional weekly/monthly/yearly templates for household expenses (rent, utilities, subscriptions).
- **Attachments:** Users can attach compressed receipt/bill photos to any expense (queued in IndexedDB when offline and uploaded automatically when online).

### 1.3 Settlements & Debt Simplification
- **Record settlements:** Direct payments between two members, explicitly **excluded** from expense totals, personal spend, averages, and expense charts.
- **Simplified debts:** Computes the minimal set of transfers needed to settle all group balances.
- **Payee payment details:** Users can optionally add payment handles/details on their profile (e.g., IBAN, Revolut tag, BLIK phone number) displayed next to settlement suggestions with one-tap copy.

### 1.4 Summaries, Trip Intelligence, Charts & Exports
- **Summaries:**
  - **Spent by me** *(primary hero metric — sum of my participated shares across expenses, excluding settlements)*
  - **Total group spend**
  - **Paid by me** *(total cash out of pocket)*
  - **Net balance**
  - **Averages** *(per-expense, per-member, and per-day for trips)*
- **Trip Intelligence (when dates are set):**
  - Daily average burn rate (total & *spent by me*).
  - Expense feed grouped by trip day (`Day 1 – Jun 12`, etc.).
  - Gentle indicator if an expense date falls outside the trip window.
- **Private personal budget:** Optional per-group spending target visible **only** to that user, rendered as a progress indicator against *Spent by me*.
- **Charts:** Interactive mobile-friendly charts (spend by category, spend over time / daily burn rate, spend by member).
- **Exports (100% client-side, works offline):**
  - **CSV export:** Full expense + split breakdown and settlements table.
  - **PNG summary card:** Clean, shareable visual summary card (group header, trip dates, total spend, *spent by me*, simplified settlements, mini category breakdown) using `html-to-image` / Canvas + **Web Share API** (`navigator.share({ files })`) for one-tap sharing to WhatsApp/Signal/iMessage.

### 1.5 Audit Log, Soft Delete & Notifications
- **Audit log / Activity feed:** Immutable history per group recording creates, edits (with before/after diff), soft deletes, and restores.
- **Soft delete + Undo:** Deleting an expense or settlement soft-deletes it (`deleted_at`) and shows an immediate Undo toast; deleted items remain visible in the audit log and can be restored.
- **Web Push notifications (included, opt-out):**
  - Supported on Android and installed iOS 16.4+ PWAs via VAPID Web Push.
  - Enabled by default (opt-out) once the browser/OS notification permission is granted—prompted on initial onboarding/first user interaction (respecting iOS/Chrome user-gesture rules)—with easy per-device disable and per-group mute toggles.
  - Alerts members to new/edited expenses and recorded settlements; cleanly disabled if VAPID keys are not configured on the server.
- **Installable PWA polish:**
  - Manifest, icons, offline app shell, safe-area inset handling for notched mobile screens.
  - Dismissible **iOS Safari "Add to Home Screen"** install helper banner (since iOS does not fire `beforeinstallprompt`).

### 1.6 Receipt Scanning (Extra — Zero Python/FastAPI)
- Separate flow: snap or select a receipt photo → OCR extracts line items + prices + tax/tip/discount → interactive checklist where each line item shows member **avatar chips** (tap to toggle participation, long-press to assign quantities like `2× Beer`).
- **Tax, tip, and discounts** distribute **proportionally** to each participant's item subtotal (not evenly).
- **Zero-Python, 0 MB idle RAM architecture:**
  - No Python/FastAPI daemon. The Go backend pre-processes the uploaded image (EXIF auto-orient, resize, grayscale/contrast normalization) and invokes a **standalone native OCR CLI** (primary target: **`RapidOcrOnnx` C++ CLI** using PaddleOCR ONNX models on CPU; fallback/alternative: pure-Rust **`ocrs`** CLI) as an **on-demand short-lived subprocess** (`exec.CommandContext`) with concurrency limited to 1 and a strict timeout.
  - Because the OCR process exits immediately after each scan, **idle RAM stays at 0 MB** while scans complete in ~1–3 seconds on the Core i3.
  - Go parses the returned `(x, y)` bounding boxes using **spatial horizontal row clustering** (pairing item descriptions on the left with prices on the right, identifying total/tax/tip/discount lines), and returns editable structured items to the UI.
  - When offline, users can still snap and attach the receipt photo immediately and run *"Scan items"* once back online.

---

## 2. Architecture & Tech Stack

### 2.1 Stack Decisions
| Layer | Choice | Rationale |
| :--- | :--- | :--- |
| **Backend** | **Go** (`net/http` + `chi`), single static binary | ~15–30 MB idle RAM; embeds built PWA assets via `//go:embed`. |
| **Database** | **SQLite (WAL mode)** via `modernc.org/sqlite` (pure Go, zero CGO) + `sqlc` + `goose` | Zero extra DB daemon RAM, trivial cross-compilation (`CGO_ENABLED=0`), single-file atomic backups. |
| **Frontend (PWA)** | **React + TypeScript + Vite + Tailwind CSS + `vite-plugin-pwa`** | Client-side SPA gives full offline control and snappy mobile navigation. |
| **Local Store** | **Dexie.js (IndexedDB)** | Local source of truth for offline reads, writes, pending outbox mutations, cached FX rates, and offline photo blobs. |
| **Charts & PNG Export** | **Recharts** + **`html-to-image`** (Canvas/SVG) | Lightweight, touch-friendly, works completely offline. |
| **Email** | **Resend** HTTP API (minimal Go client) | Used for optional magic links, password resets, and explicit email invites; guarded by `MAIL_DAILY_LIMIT` (default `90`) to stay safely within Resend's per-account free tier (100/day, 3,000/mo). |
| **FX Rates** | **Frankfurter API** (ECB, free, no key) | Polled by a Go background goroutine every 6 hours, cached in SQLite, synced to clients for offline entry. |
| **Web Push** | **`webpush-go`** (VAPID) | Pure Go, zero external services. |
| **Receipt OCR** | On-demand native CLI (`RapidOcrOnnx` / `ocrs`) invoked from Go | 0 MB idle RAM, no Python runtime, ~1–3s CPU scan. |

### 2.2 Repository Layout
```text
splittr/
├── backend/
│   ├── cmd/splittr/main.go        # HTTP server, background jobs, embeds frontend/dist
│   ├── internal/
│   │   ├── api/                   # Handlers, middleware, rate limiter, SSE hub
│   │   ├── auth/                  # Argon2id passwords, Resend magic links, Passkeys, sessions
│   │   ├── db/                    # SQLite setup, migrations/, sqlc generated code
│   │   ├── ledger/                # Integer split math & debt simplification
│   │   ├── sync/                  # Outbox push, delta pull, audit log writer
│   │   ├── fx/                    # Frankfurter cron fetcher & rate cache
│   │   ├── ocr/                   # Image preprocess + native OCR CLI runner + row parser
│   │   ├── push/                  # VAPID Web Push dispatcher
│   │   └── storage/               # Authorized local filesystem storage for media/receipts
│   └── go.mod
├── frontend/
│   ├── src/
│   │   ├── db/                    # Dexie.js schema, outbox queue, sync worker
│   │   ├── ledger/                # TS mirror of integer split math & debt simplification
│   │   ├── features/              # auth, groups, expenses, receipts, summaries, charts, exports
│   │   ├── components/            # Mobile shell, Quick Add sheet, iOS install helper
│   │   └── sw.ts                  # Workbox service worker + Push event handler
│   └── package.json
├── shared/
│   └── ledger_vectors.json        # Golden test vectors run by both `go test` and `vitest`
├── deploy/
│   └── docker-compose.yml         # Production compose joining external `web` network
├── .github/workflows/
│   ├── ci.yml                     # Go tests, TS typecheck/unit tests, ledger parity check
│   └── docker.yml                 # Build/push GHCR image + Tailscale SSH deploy
├── Dockerfile                     # Multi-stage: Node build -> Go static build -> slim runtime + OCR CLI
├── SPEC.md                        # This document
├── DESIGN.md                      # Phase 0 design system (upcoming)
└── AGENTS.md                      # Agent & contributor rules
```

---

## 3. Authentication & Security

### 3.1 Supported Sign-In Methods
1. **Username (or Email) + Password** *(always available, zero email quota required)*
   - Email is optional at signup; attaching an email enables magic links, password resets, and email invites.
   - Passwords hashed with **Argon2id** (`golang.org/x/crypto/argon2`, OWASP parameters, 16-byte random salt, constant-time verification).
2. **Email Magic Link (via Resend)** *(for accounts with an email address)*
   - Single-use 256-bit random tokens stored as SHA-256 hashes with 15-minute expiry.
   - In local dev without `RESEND_API_KEY`, magic links log cleanly to stdout.
3. **Passkeys (WebAuthn)** *(optional account upgrade)*
   - Supported natively on modern Android/Chrome (Android 9+ with Google Play Services), iOS 16+/Safari, macOS, and Windows 11.
   - Kept optional alongside password & magic link so de-Googled Android devices or older browsers are never locked out.

### 3.2 Brute-Force & Abuse Protection
Because the server runs behind Cloudflare Tunnel, real client IPs are read from `CF-Connecting-IP` (only trusted because the container publishes no host ports and is reachable solely through the tunnel).
- **Per-IP rate limiting:** Sliding-window limits on `/api/auth/login`, `/api/auth/register`, `/api/auth/magic-link`, and `/api/guest/*` (e.g., 10 requests / 15 min per IP on auth endpoints).
- **Per-account progressive backoff & lockout (SQLite-persisted):** Tracks consecutive failures per normalized username/email across restarts; applies progressive cooldowns (e.g., 5 failures → 5 min, 10 → 15 min, 15+ → 60 min).
- **Anti-enumeration & timing equalization:** Login always returns a generic `"Invalid credentials"` error and performs a dummy Argon2id hash when a username does not exist.
- **Session management:** 256-bit random tokens in `HttpOnly`, `Secure`, `SameSite=Lax` cookies; stored as SHA-256 hashes in SQLite with sliding expiry, rotated on login/password change, with a *"Sign out all devices"* control.
- **Authorized media serving:** Group photos and receipt attachments are **never** served as public static files; every file request verifies active group membership (or valid guest token) in SQLite.
- **Bearer token hygiene:** Invite tokens and guest-view tokens use 256-bit cryptographic randomness, are stored hashed (SHA-256), are revocable, and are redacted from server logs.

---

## 4. Data Model (SQLite WAL)

**Invariants:**
- All primary keys for synced entities are client-generated **UUIDv7** (sortable, safe to mint offline).
- All monetary values are `INTEGER` minor units (`*_minor`), paired with an ISO-4217 minor-unit scale table (`0` for JPY/KRW, `2` for EUR/USD/PLN, `3` for KWD). **No floating-point money math anywhere.**
- Exchange rates are stored as `fx_rate_micros INTEGER` (`1.000000 = 1_000_000`).
- Every synced entity carries `version INTEGER`, `updated_at INTEGER` (unix ms), and `deleted_at INTEGER NULL` (soft delete).

### Core Tables
- **`users`**: `id`, `username` (unique, case-insensitive), `email` (nullable, unique when set), `password_hash` (nullable if magic-link-only), `name`, `avatar_path`, `default_currency`, `payment_info_json`, `failed_login_count`, `locked_until`, `created_at`, `updated_at`.
- **`sessions`**, **`magic_links`**, **`passkeys`**, **`push_subscriptions`**.
- **`groups`**: `id`, `name`, `kind` (`trip` | `household` | `other`), `photo_path`, `default_currency`, `trip_start_date`, `trip_end_date`, `default_split_member_ids_json`, `guest_token_hash`, `created_by`, `version`, `updated_at`, `deleted_at`.
- **`group_members`**: `id`, `group_id`, `user_id` (*NULL for placeholder friends*), `display_name`, `role` (`owner` | `member`), `personal_budget_minor` (*private to `user_id`*), `joined_at`, `left_at` (*soft-leave*), `version`, `updated_at`, `deleted_at`.
- **`group_invites`**: `id`, `group_id`, `token_hash`, `email` (*optional*), `claim_member_id` (*optional*), `created_by`, `expires_at`, `accepted_by`, `accepted_at`.
- **`categories`**: `id`, `group_id` (*NULL for global defaults*), `name`, `icon`, `color`, `version`, `updated_at`, `deleted_at`.
- **`expenses`**: `id`, `group_id`, `title`, `notes`, `category_id`, `expense_date`, `original_amount_minor`, `original_currency`, `fx_rate_micros`, `base_amount_minor`, `payer_split_mode`, `expense_split_mode`, `created_by`, `version`, `updated_at`, `deleted_at`.
- **`expense_payers` / `expense_shares`**: `(expense_id, member_id, input_value, amount_minor)`.
- **`expense_receipt_items`**: `id`, `expense_id`, `name`, `amount_minor`, `item_type` (`item` | `tax` | `tip` | `discount`), `member_weights_json`.
- **`attachments`**: `id`, `group_id`, `expense_id`, `storage_path`, `mime_type`, `size_bytes`, `uploaded_by`, `created_at`, `deleted_at`.
- **`settlements`**: `id`, `group_id`, `from_member_id`, `to_member_id`, `amount_minor`, `note`, `settled_at`, `created_by`, `version`, `updated_at`, `deleted_at`.
- **`recurring_rules`**: `id`, `group_id`, `template_json`, `cadence`, `next_run_date`, `active`, `version`, `updated_at`, `deleted_at`.
- **`fx_rates`**: `(base_currency, quote_currency, rate_micros, fetched_at)`.
- **`audit_events`**: `seq INTEGER PRIMARY KEY AUTOINCREMENT`, `group_id`, `entity_type`, `entity_id`, `action` (`create` | `update` | `delete` | `restore`), `actor_user_id`, `before_json`, `after_json`, `created_at`.
- **`sync_log`**: `seq INTEGER PRIMARY KEY AUTOINCREMENT`, `group_id`, `entity_type`, `entity_id`, `mutation_id TEXT UNIQUE`, `created_at`.

---

## 5. Local-First Sync & Deterministic Ledger Math

### 5.1 Sync Protocol
1. **Local write:** UI writes immediately to Dexie.js and appends `{ mutationId, entityType, entityId, op, baseVersion, payload }` to `outbox`.
2. **Idempotent push (`POST /api/sync/push`):** Flushes outbox when online. Server validates membership, deduplicates by `mutationId`, writes inside a single SQLite transaction, records `audit_events` + `sync_log`, and returns the new `seq`.
   - **Conflict resolution:** Entity-level last-write-wins with full before/after snapshots stored in `audit_events` so overwritten edits are never lost and can be restored.
3. **Delta pull (`GET /api/sync/pull?since=<seq>`):** Returns all updated/soft-deleted records for the user's groups since `seq` plus current `fx_rates`.
4. **Live nudges (`GET /api/events`):** SSE endpoint pushes `{ groupId, seq }` so connected clients immediately pull updates.
5. **Offline attachments:** Compressed client-side to WebP (~150–300 KB), stored as blobs in IndexedDB while offline, and uploaded in the background on reconnect.

### 5.2 Deterministic Ledger Math
- **Penny remainder allocation:** Largest Remainder Method (Hamilton) with deterministic tie-breaking seeded by `expense_id` so every split sums to `base_amount_minor` to the exact minor unit without consistently penalizing the same member.
- **Debt simplification:** Computes net balances (`paid - share + settlements_paid - settlements_received`), applies exact zero-sum subset splitting for groups ≤ 12 members, and greedy min-cash-flow matching otherwise.
- **Cross-language parity:** Both Go (`backend/internal/ledger`) and TypeScript (`frontend/src/ledger`) must pass the exact same `shared/ledger_vectors.json` test suite.

---

## 6. Deployment (Self-Hosted Server + Cloudflare Tunnel)

Follows the established server pattern from `HeartfeltMessages` and `sheetsolver`:
- **Image build & registry:** `.github/workflows/docker.yml` builds the multi-stage Docker image and pushes to `ghcr.io/gbrzeczek/splittr` (triggered on `v*` tags / manual dispatch).
- **Automated deploy:** GitHub Actions joins the private tailnet via `tailscale/github-action@v3` (`tag:ci`), copies `deploy/docker-compose.yml` to `/srv/splittr`, writes runtime secrets from the GitHub `production` environment to `/srv/splittr/.env.app` (mode `600`) over SSH stdin, and runs `docker compose pull && docker compose up -d`.
- **Networking & TLS:**
  - **No host ports published.** The `splittr` container joins the external Docker network `web` (`external: true`) alongside the server's existing `cloudflared` container, which routes HTTPS traffic from the public domain to `http://splittr:8080`.
  - Reads visitor IP from `CF-Connecting-IP` (`SPLITTR_CLIENT_IP_HEADER=CF-Connecting-IP`).
- **Persistence & backups:**
  - Single named volume (or bind volume) storing the SQLite database (`/var/lib/splittr/db/splittr.db`) and uploaded media (`/var/lib/splittr/media`), owned by non-root UID `10001`.
  - Scheduled online SQLite backups (`VACUUM INTO`) + media backup (optional encrypted R2 backup container following `HeartfeltMessages/deploy/backup`, configured via server-only `.env`).
- **Resource limits:** `mem_limit: 512m` (or `1g` with OCR enabled) so a runaway OCR scan can never starve other services on the 8 GB host.

---

## 7. Phased Roadmap

### Phase 0 — Design System *(Dedicated Design Session)*
- Establish visual direction, color palette (light & dark mode), typography, spacing, iconography, mobile navigation ergonomics, Quick Add bottom sheet layout, receipt avatar-chip patterns, and PNG summary card styling.
- **Exit criterion:** Approved `DESIGN.md` committed to the repository.

### Phase 1 — Repo Scaffold, Auth, PWA Shell & Ledger Core
- Scaffold Go backend (`chi`, `modernc.org/sqlite`, `goose`, `sqlc`) and Vite + React + Tailwind + `vite-plugin-pwa` frontend applying `DESIGN.md`.
- Implement full Auth: Username/Email + Password (Argon2id + layered brute-force protection), Resend magic links (with dev stdout fallback & daily quota guard), Passkeys (WebAuthn), and session management.
- Implement mobile shell + dismissible iOS Safari "Add to Home Screen" helper.
- Implement deterministic ledger engine in Go & TypeScript passing `shared/ledger_vectors.json`.

### Phase 2 — Groups, Ghost Members, Invites & Local-First Sync
- Group CRUD (kind, trip dates, photo, locale-detected default currency, default split participants).
- Ghost members, shareable invite links + Resend email invites, ghost-member claiming on join, soft-leave with non-zero balance warning.
- Dexie.js local store, outbox push, delta pull, SSE live updates, and Read-Only Guest View (`/g/:token`).

### Phase 3 — Expenses, Multi-Payer, FX, Settlements & Audit Log
- 2-tap Quick Add sheet + full split modes (`even`, `exact`, `percent`, `shares`) for both payers and participants.
- Frankfurter FX cron + per-expense currency/rate override (offline cached).
- Categories, settlements, simplified debts (with payee payment info), recurring expenses.
- Offline-queued compressed photo attachments, Activity/Audit Log, and Soft Delete with Undo toast.

### Phase 4 — Summaries, Trip Intelligence, Charts, Exports & Web Push
- Summaries (*Spent by me* hero metric, Total, Paid by me, Net balance, Averages), Trip Intelligence (daily burn rate, day-grouped feed, out-of-range warnings), and private personal budget.
- Recharts visualizations.
- Offline client-side CSV export & shareable PNG summary card (Web Share API).
- Opt-out Web Push notifications (VAPID) for Android & iOS 16.4+ PWAs, with per-device disable and per-group mute controls.

### Phase 5 — Zero-Python Receipt Scanning & Production Deploy
- Integrate on-demand native OCR CLI (`RapidOcrOnnx` / `ocrs`) + Go image pre-processing & spatial row parser.
- Interactive itemized receipt UI (avatar chips, quantities, proportional tax/tip/discount).
- Production `Dockerfile`, `deploy/docker-compose.yml` (external `web` network + Cloudflare Tunnel), GitHub Actions CI & Tailscale SSH deploy workflow, and backup runbook.
