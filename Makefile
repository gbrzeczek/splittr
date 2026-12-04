# Splittr development tasks. Run `make help` for the list.

BIN := backend/bin/splittr

.PHONY: help install dev-api dev-web test test-go test-web typecheck build sqlc vet clean

help: ## Show this help
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*## "} {printf "  %-10s %s\n", $$1, $$2}'

install: ## Install frontend dependencies and download Go modules
	cd frontend && npm ci
	cd backend && go mod download

dev-api: ## Run the Go API on :8080 (Vite on :5173 proxies /api to it)
	cd backend && SPLITTR_BASE_URL=http://localhost:5173 go run ./cmd/splittr

dev-web: ## Run the Vite dev server on :5173
	cd frontend && npm run dev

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
