# syntax=docker/dockerfile:1
#
# Splittr single-container production image:
#   - Embedded React PWA (Vite + Workbox)
#   - Static Go binary (CGO_ENABLED=0, SQLite WAL via modernc.org/sqlite)
#   - On-demand pure-Rust native OCR CLI (`ocrs`) + pre-baked ONNX models
#     (0 MB idle RAM; spawned per scan with concurrency = 1)
#
# Non-root UID/GID 10001. No Python runtime.

ARG NODE_VERSION=22
ARG GO_VERSION=1.26
ARG RUST_VERSION=1
ARG DEBIAN_RELEASE=bookworm
ARG OCRS_CLI_VERSION=0.14.0

# --- 1. Frontend PWA build ---
FROM node:${NODE_VERSION}-${DEBIAN_RELEASE}-slim AS web
WORKDIR /src/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
COPY shared/ ../shared/
RUN npm run build

# --- 2. Go static binary with embedded PWA ---
FROM golang:${GO_VERSION}-${DEBIAN_RELEASE} AS go-build
WORKDIR /src/backend
COPY backend/go.mod backend/go.sum ./
RUN go mod download
COPY backend/ ./
COPY --from=web /src/frontend/dist ./internal/web/dist
RUN CGO_ENABLED=0 go build -tags embedui -trimpath -ldflags="-s -w" -o /out/splittr ./cmd/splittr

# --- 3. Pure-Rust native OCR CLI (`ocrs`) + pre-baked ONNX models ---
FROM rust:${RUST_VERSION}-slim-${DEBIAN_RELEASE} AS ocr-build
ARG OCRS_CLI_VERSION
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*
RUN cargo install --locked ocrs-cli --version "${OCRS_CLI_VERSION}" --features onnx \
 && mkdir -p /out/models \
 && cp /usr/local/cargo/bin/ocrs /out/ocrs \
 && strip /out/ocrs \
 && curl -fsSL -o /out/models/text-detection.onnx https://ocrs-models.s3-accelerate.amazonaws.com/text-detection.onnx \
 && curl -fsSL -o /out/models/text-recognition.onnx https://ocrs-models.s3-accelerate.amazonaws.com/text-recognition.onnx

# --- 4. Minimal Debian runtime (UID 10001, zero Python) ---
FROM debian:${DEBIAN_RELEASE}-slim AS runtime
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 splittr \
 && useradd --system --uid 10001 --gid splittr --no-create-home --shell /usr/sbin/nologin splittr \
 && mkdir -p /var/lib/splittr/db /var/lib/splittr/media /usr/local/share/splittr/ocr \
 && chown -R splittr:splittr /var/lib/splittr \
 && chmod 700 /var/lib/splittr /var/lib/splittr/db /var/lib/splittr/media

COPY --from=go-build /out/splittr /usr/local/bin/splittr
COPY --from=ocr-build /out/ocrs /usr/local/bin/ocrs
COPY --from=ocr-build /out/models/ /usr/local/share/splittr/ocr/

ENV SPLITTR_ADDR=:8080 \
    SPLITTR_DB_PATH=/var/lib/splittr/db/splittr.db \
    SPLITTR_MEDIA_DIR=/var/lib/splittr/media \
    SPLITTR_OCR_BIN=/usr/local/bin/ocrs \
    SPLITTR_OCR_ENGINE=ocrs \
    SPLITTR_OCR_MODEL_DIR=/usr/local/share/splittr/ocr \
    SPLITTR_OCR_TIMEOUT_SECONDS=20

USER splittr
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["/usr/local/bin/splittr", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/splittr"]
