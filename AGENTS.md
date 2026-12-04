# AGENTS.md

Instructions for AI coding agents and human contributors working on **Splittr**.

## Read first

| File | Purpose |
| :--- | :--- |
| [SPEC.md](SPEC.md) | Confirmed product requirements, architecture, SQLite schema, sync protocol, auth, deployment, and phased roadmap |
| [DESIGN.md](DESIGN.md) | Approved visual design system ("Inset"): color and type tokens, layout, navigation, and mobile component rules |

## Ground rules

1. **Work phase by phase.** Follow the phases in [SPEC.md](SPEC.md). Do not build ahead into later phases unless explicitly asked. Apply [DESIGN.md](DESIGN.md) for all visual design tokens and styling; do not introduce ad-hoc colors, radii, or type sizes.
2. **Offline-first is an invariant.** Every core read and write (viewing groups, adding/editing/deleting expenses, settlements, summaries, charts, CSV/PNG export) must work offline via Dexie.js + outbox sync. Never introduce a flow that breaks completely without a network connection when it can be queued locally.
3. **Integer money math only.** Never use floating-point numbers (`float64` / JS `number` decimals) for monetary storage, splits, FX conversion, or balances. Use integer minor units (`*_minor`) and scaled integer FX rates (`fx_rate_micros`).
4. **Go ↔ TypeScript ledger parity.** Any change to split calculation, penny remainder allocation, or debt simplification must be implemented identically in both `backend/internal/ledger` and `frontend/src/ledger` and verified against `shared/ledger_vectors.json`.
5. **Preserve ledger history.** Never hard-delete expenses, settlements, or members with historical participation. Use soft deletes (`deleted_at`), soft-leave (`left_at`), and append immutable `audit_events` for all mutations.
6. **Keep server memory low.** The production host is a Core i3 with 8 GB RAM running multiple services. Keep the backend a single Go binary with SQLite WAL mode. Do not introduce heavy background daemons, Python/FastAPI runtimes, or headless browsers for exports or OCR (use client-side Canvas/SVG for PNG export and on-demand native OCR CLI subprocesses with concurrency = 1).
7. **Authenticate and authorize every request.** Every API route (except public auth endpoints and validated `/api/guest/:token` read-only endpoints) must verify session authentication and active group membership in SQLite. Never serve uploaded group photos or receipt attachments as unauthenticated static files.
8. **Brute-force & token hygiene.** Use Argon2id for passwords with timing-equalized anti-enumeration, persist per-account lockout state in SQLite, rate-limit auth endpoints using `CF-Connecting-IP` (when configured behind Cloudflare Tunnel), store session/invite/magic-link/guest tokens as SHA-256 hashes only, and redact bearer tokens from logs.
9. **Keep secrets out of Git and Docker images.** Runtime app secrets (`RESEND_API_KEY`, `MAIL_FROM`, `VAPID_*`, etc.) live in the GitHub `production` environment and are written to `.env.app` (mode `600`) during deploy. Server-only secrets live in `.env` on the host. Never log secrets or commit `.env` files.
10. **Mobile-first accessibility.** Primary flows must work cleanly one-handed on phones (including iOS Safari standalone PWA safe areas), by keyboard, and with `prefers-reduced-motion`.

## Implementation conventions

- **Backend:** Go 1.26 (`CGO_ENABLED=0`), `modernc.org/sqlite` (WAL mode, `busy_timeout`, foreign keys enabled), `goose` migrations, `sqlc` typed queries, `chi` router. Embed `frontend/dist` with `//go:embed` in production builds.
- **Frontend:** React + TypeScript + Vite + Tailwind CSS + `vite-plugin-pwa` + `Dexie.js`. Client-generated **UUIDv7** IDs for all synced entities.
- **Deployment:** Single Docker image pushed to `ghcr.io/gbrzeczek/splittr`. Joins the external `web` Docker network behind Cloudflare Tunnel with no published host ports.
- **Email quota safety:** Resend's free tier is shared per account (100/day, 3,000/month). Guard outgoing mail with `MAIL_DAILY_LIMIT` and keep username+password login and shareable invite links fully functional without sending email.

## Verification

Run checks proportionate to the change before finishing (`make test` runs both suites; `make build` produces the embedded binary):
- Backend: `go test ./...` and `go vet ./...` (including `shared/ledger_vectors.json` parity tests).
- Frontend: TypeScript check, Vitest unit tests (including `shared/ledger_vectors.json`), and production `npm run build`.
- Prioritize tests for authorization boundaries, brute-force lockouts, ghost-member claiming, offline outbox idempotency/conflict preservation, multi-payer/multi-currency split rounding, debt simplification, and guest-token revocation.

## Documentation & Collaboration

- Update `SPEC.md` and `DESIGN.md` whenever a product or architectural decision changes. Docs describe the **current state**—replace outdated text rather than appending dated logs, and leave history to git.
- Keep scope tied to the active request and report clearly what changed, what was verified, and any remaining configuration needed.
