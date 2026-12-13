# Splittr development tasks. Run `make help` for the list.

BIN := backend/bin/splittr

TAILNET_HOST = $(shell tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null)

.PHONY: help install dev-api dev-web dev-phone test test-go test-web typecheck build sqlc vet clean

help: ## Show this help
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "} {printf "  %-10s %s\n", $$1, $$2}'

install: ## Install frontend dependencies and download Go modules
	cd frontend && npm ci
	cd backend && go mod download

dev-api: ## Run the Go API on :8080 (Vite on :5173 proxies /api to it)
	cd backend && SPLITTR_BASE_URL=http://localhost:5173 go run ./cmd/splittr

dev-web: ## Run the Vite dev server on :5173
	cd frontend && npm run dev

dev-phone: ## Build the PWA and serve it over HTTPS on your tailnet (open it on your phone)
	@test -n "$(TAILNET_HOST)" || { echo "Tailscale isn't running on this machine."; exit 1; }
	cd frontend && npm run build
	tailscale serve --bg 8080
	@echo "Open https://$(TAILNET_HOST) on your phone (Tailscale on), then Share > Add to Home Screen."
	cd backend && SPLITTR_ADDR=127.0.0.1:8080 SPLITTR_BASE_URL=https://$(TAILNET_HOST) SPLITTR_WEB_DIR=../frontend/dist go run ./cmd/splittr

test: test-go test-web ## Run all tests (including ledger parity vectors)

test-go: vet ## Go tests
	cd backend && go test ./...

vet:
	cd backend && go vet ./...

test-web: ## Frontend typecheck and unit tests
	cd frontend && npm run typecheck && npm test

typecheck:
	cd frontend && npm run typecheck

sqlc: ## Regenerate typed queries after editing migrations or queries
	cd backend && sqlc generate

build: ## Production build: PWA embedded into a static Go binary
	cd frontend && npm run build
	rm -rf backend/internal/web/dist
	cp -r frontend/dist backend/internal/web/dist
	cd backend && CGO_ENABLED=0 go build -tags embedui -trimpath -ldflags="-s -w" -o bin/splittr ./cmd/splittr
	@echo "built $(BIN)"

clean:
	rm -rf frontend/dist backend/internal/web/dist backend/bin
