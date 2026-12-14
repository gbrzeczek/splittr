# Splittr

A mobile-first, local-first PWA for splitting group expenses. It is a Go binary with SQLite and an embedded React PWA, built to run on a small self-hosted server.

- [SPEC.md](SPEC.md): product behavior, architecture, data model and sync protocol
- [DESIGN.md](DESIGN.md): the "Inset" design system
- [AGENTS.md](AGENTS.md): invariants for contributors and coding agents
- [docs/DEPLOY.md](docs/DEPLOY.md): production deployment and backup runbook

## Development

Requirements: Go 1.26+, Node 22+, and [`sqlc`](https://sqlc.dev) 1.31 if you change SQL (or run `make check`).

```bash
make install      # npm ci (frontend, e2e) + go mod download
make dev-api      # Go API on :8080 (emails print to stdout)
make dev-web      # Vite on :5173, proxies /api to :8080
make test         # go vet + go test, typecheck + Vitest, Go/TS ledger parity on random cases
make lint         # golangci-lint (with gofmt) and type-aware oxlint
make check        # lint + test + generated code is up to date (what CI runs, minus e2e)
make build        # PWA embedded into a static binary at backend/bin/splittr
make e2e          # build, then Playwright end-to-end tests (e2e/) on an emulated iPhone
make sqlc         # regenerate backend/internal/db/dbq after editing SQL
```

In development, `/dev/ui` shows a gallery of the design-system components. Configuration is documented in [.env.example](.env.example). For Web Push, generate keys with `backend/bin/splittr vapid-keys`.

The e2e tests need Chromium once: `cd e2e && npx playwright install chromium`. Pass Playwright flags with `make e2e ARGS="--ui"`.
