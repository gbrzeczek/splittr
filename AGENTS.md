# AGENTS.md

Rules for anyone changing **Splittr**. Read [SPEC.md](SPEC.md) for behavior and architecture, and [DESIGN.md](DESIGN.md) for visual tokens and components.

## Invariants

1. **Offline-first.** Every core read and write (groups, expenses, settlements, summaries, charts, exports) works offline through Dexie + the sync outbox.
2. **Integer money only.** Amounts are integer minor units (`*_minor`) and rates are `fx_rate_micros`. No floats for money, in Go or TypeScript.
3. **Ledger parity.** Split, rounding and debt-simplification changes go into both `backend/internal/ledger` and `frontend/src/ledger` and must pass `shared/ledger_vectors.json`.
4. **Keep history.** Soft-delete (`deleted_at`) and soft-leave (`left_at`). Never hard-delete ledger data. Changes to shared group data append an `audit_events` row.
5. **Authorize every request.** Check the session and active group membership in SQLite. The exceptions are the public auth endpoints and token-validated guest/invite reads. Never serve media as public static files.
6. **Token hygiene.** Store tokens only as SHA-256 hashes, hash passwords with Argon2id, keep lockouts in SQLite and redact bearer tokens from logs.
7. **Stay light.** The app runs as one Go binary with SQLite (WAL) on a small shared host. Don't add daemons, Python or headless browsers. OCR is an on-demand CLI subprocess with concurrency 1.
8. **No secrets in Git or images.** Runtime secrets come from the GitHub `production` environment, written to `.env.app` at deploy.
9. **Design tokens only.** Use only the colors, radii and type styles in DESIGN.md. Every flow must work one-handed on a phone, by keyboard, and with reduced motion.

## Verification

`make test` runs `go vet`, `go test`, the TypeScript typecheck and Vitest (both test suites include the ledger vectors; Vitest also scans the frontend for design-token violations). Run `make build` (or `npm run build`) when a change touches the build.

`make e2e` builds and runs the Playwright journeys in `e2e/` against the real binary. Run it when a change touches sync, offline behaviour, the service worker or a covered flow, and keep its locators on roles and labels.

## Docs

Update SPEC.md and DESIGN.md when a behavior or design decision changes. They describe the current state: replace outdated text and leave history to git.
