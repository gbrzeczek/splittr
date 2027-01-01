# Splittr — Product & Technical Specification

A mobile-first, offline-first PWA for splitting expenses across trips, households and friend groups, self-hosted on a small server (Core i3, 8 GB RAM) behind Cloudflare Tunnel. This document records product rules and architectural decisions; implementation details live in the code.

---

## 1. Product

### 1.1 Groups & Membership
- **Groups** are a trip (with optional dates), a household or other, with a name, an optional photo, a default currency and default split participants.
- **Permissions:** any active member edits settings and manages placeholders; members rename only themselves; only an owner deletes or restores a group. When the last owner leaves, the longest-standing account takes over.
- **Placeholders** ("ghost" members without accounts) can be created offline. When a person joins through an invite they can **claim** a placeholder, and its history becomes theirs.
- **Invites:** shareable links (the main path: multi-use, expiring, revocable, shown once because only the hash is stored), optional email invites, and account-level app invites that satisfy `invite_only` registration. When email can't be sent, the inviter gets the link instead.
- **No global user directory:** you can only find or add people who already share a group with you. The server enforces this.
- **Guest view** (`/g/:token`): a revocable read-only link for people without accounts, showing expenses, balances, charts and payment details. It never shows account ids, photos or private budgets.
- **Leaving** is a soft-leave that keeps history. The app warns you when your balance isn't zero.

### 1.2 Expenses, Splits & Currencies
- **Quick Add** is the core flow: an amount on a keypad with smart defaults (paid by me, split evenly among the default participants, the group currency, today). Anything else is one tap away and never slows down everyday entry.
- **Splits:** who paid and who shares can each be split evenly, by exact amounts, by percentages or by shares. Participants can also be split by **items** (from a receipt scan or typed in by hand).
- **Currencies:** any expense can be in any currency. The rate is auto-filled from cached ECB rates and can be edited, and the converted amount is locked on the expense. The group currency can change at any time: existing expenses keep the currency they were counted in, so **balances are per currency and never converted**.
- **Categories:** 8 built-ins with optional subcategories, plus custom per-group categories (reusable across your groups). Categories are suggested offline from your own history and a PL/EN keyword list.
- **Recurring expenses:** weekly, monthly or yearly rules. The server creates each occurrence (catching up after downtime) and pauses a rule that stops validating.
- **Photos:** receipts can be attached offline and upload later.

### 1.3 Settlements
- Payments between members settle balances and **never count as spending**.
- A payment can be made in another currency at an exchange rate, which locks the amount it settles.
- **Settle up** suggests the fewest payments per currency, shown with the payee's optional payment details (IBAN, Revolut, …) and one-tap copy.

### 1.4 Summaries, Charts, Exports & Import
All of these are computed **on the device**, so they work offline, and always per currency.
- **Summaries:** *Spent by me* (the hero metric: my shares), the group total, paid by me, net balance and averages. Trips also show a daily burn rate and a feed grouped by trip day.
- **Private budget:** an optional per-group target that only its owner sees. It's stored in private per-account prefs and never shown to other members, guests or the audit log.
- **Charts:** by category (with a subcategory drill-down), over time and by person, with a person filter.
- **Exports:** CSV (exact decimals, safe against spreadsheet formula injection) and a PNG summary card shared through Web Share.
- **Splitwise import:** JSON only, because Splitwise's CSV loses multi-payer detail. It works per group or for many groups at once, maps people to members or placeholders, skips rows already imported, and is queued as one local transaction without push alerts.

### 1.5 History, Notifications & PWA
- **Audit log:** an immutable per-group history of every create, edit (before → after), delete and restore. Deletes are soft, with Undo, and anything can be restored.
- **Web Push** (opt-out) for Android and installed iOS PWAs. Members are notified of others' new or edited expenses and payments; groups can be muted, and devices can opt out. Subscriptions are tied to sessions, only known push services are accepted, and push is off when VAPID keys aren't set.
- **PWA:** an offline app shell, the iOS "Add to Home Screen" helper, resuming the last screen and the unsaved expense form after iOS evicts the app, an *Add expense* shortcut, and an Android share target for receipt photos.

### 1.6 Receipt Scanning
- Scan a receipt to get its title, date, currency, items and tax/tip/discount as an itemized split. Members are assigned per item with avatar chips and quantities.
- Tax, tip and discounts are distributed in proportion to each person's item subtotal.
- On the server, OCR is an on-demand native CLI subprocess (`ocrs`, or RapidOcrOnnx), one scan at a time with a timeout. It is off unless `SPLITTR_OCR_BIN` is set. Offline, the photo is attached now and can be scanned later.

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
| **Telemetry** | OpenTelemetry over OTLP (`backend/internal/telemetry`) | Optional: logs, one trace per API request with its queries, and response times. Logs always go to stdout too |
| **FX rates** | Frankfurter (ECB), polled every 6 h and cached in SQLite | Synced to clients for offline rate auto-fill |
| **Web Push** | `webpush-go` (VAPID) | No external push service to run |
| **Receipt OCR** | Native CLI run as a subprocess | No resident process |

### 2.2 Repository layout
```text
backend/    Go server (cmd/splittr, internal/: api, auth, db, groups, ledger, ocr, push, …)
frontend/   React PWA (src/: db, ledger, features, components/ui, lib, sw.ts)
shared/     ledger_vectors.json, run by both test suites
deploy/     Production compose file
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
- Every bearer token (session, invite, guest, magic link) is 256-bit random, stored only as a SHA-256 hash, revocable and redacted from logs and traces. Traces hold the matched route, the client IP and the browser, but no query strings, query values or Web Push addresses.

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

One Docker image (`ghcr.io/gbrzeczek/splittr`, built and deployed by `.github/workflows/docker.yml` on `v*` tags, using the shared `gbrzeczek/homelab-actions` workflows) runs behind Cloudflare Tunnel on the external `web` network with no published host ports, so `CF-Connecting-IP` can be trusted. Data (SQLite database and media) lives in one volume owned by UID `10001`. `mem_limit` caps the container so an OCR scan can't starve the host. The server's `homelab-backup` service backs up the database and media nightly and before each deploy. Setup, secrets, rollback and restore steps are in [docs/DEPLOY.md](docs/DEPLOY.md).
