# Splittr

A mobile-first, local-first PWA for splitting group expenses—built to run with a minimal memory footprint on a self-hosted server (**Go + SQLite + React PWA**).

## Documentation

- [SPEC.md](SPEC.md) — Product requirements, local-first sync architecture, SQLite data model, security & deployment design, and phased implementation roadmap.
- [DESIGN.md](DESIGN.md) — The "Inset" visual design system: tokens, typography, layout and mobile component rules.
- [AGENTS.md](AGENTS.md) — Engineering conventions, invariants, and guidelines for contributors and coding agents.
- [docs/DEPLOY.md](docs/DEPLOY.md) — Production Docker deployment (Cloudflare Tunnel, Tailscale SSH, GitHub Actions) and online SQLite backup/restore runbook.

## Status

**Phases 1–5 are complete:** accounts (password, magic links, passkeys, brute-force protection), the PWA shell in the Inset design, the deterministic ledger in Go and TypeScript, local-first groups with invites, placeholders and a read-only guest view, expenses with multi-payer splits, FX, settlements, recurring expenses, receipt photos and an activity log, summaries (*Spent by me*, averages, trip burn rate, private budget), charts, offline CSV/PNG exports, Splitwise CSV import, opt-out Web Push, zero-Python receipt scanning (`ocrs` / `RapidOcrOnnx`) with interactive itemized avatar-chip quantities, and production Docker + R2 backup + GitHub Actions deployment.

## Development

Requirements: Go 1.26+ (an older Go downloads the 1.26 toolchain automatically), Node 22+, and [`sqlc`](https://sqlc.dev) if you change SQL.

```bash
make install      # npm ci + go mod download
make dev-api      # Go API on :8080 (emails print to stdout)
make dev-web      # Vite on :5173, proxies /api to :8080 — open http://localhost:5173
```

In development, `/dev/ui` shows a gallery of the design-system components.

```bash
make test         # go vet + go test, TypeScript typecheck + Vitest (incl. shared/ledger_vectors.json)
make build        # PWA embedded into a static binary at backend/bin/splittr
make sqlc         # regenerate backend/internal/db/dbq after editing migrations or queries
```

Run the production binary with `SPLITTR_BASE_URL=http://localhost:8080 backend/bin/splittr`. For Web Push, generate keys once with `backend/bin/splittr vapid-keys` and set `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` (push stays off without them). End-to-end scripts for an emulated iPhone live in `e2e/` (see the header of each). Configuration is documented in [.env.example](.env.example).
