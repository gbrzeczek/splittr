# Deploying Splittr

Production deployment and backup runbook for running Splittr on a self-hosted server (Core i3, 8 GB RAM) behind Cloudflare Tunnel, following the `HeartfeltMessages` and `sheetsolver` deployment pattern.

## Architecture

```text
visitor ──HTTPS──▶ Cloudflare ──tunnel──▶ cloudflared (existing container)
                                              │  external `web` network
                                              ▼
                                   splittr  (Go binary + embedded PWA + on-demand ocrs CLI, :8080)
                                              │  volume `splittr-data` (/var/lib/splittr)
                                              ▼
                                   db/splittr.db (SQLite WAL) + media/ (UID 10001)

backup (optional, nightly) ── online VACUUM INTO + media ──▶ restic (encrypted) ──▶ Cloudflare R2
GitHub Actions (v* tag)    ── Tailscale + SSH            ──▶ docker compose pull && up -d
```

- **No published host ports.** `splittr` joins the external Docker network `web` (override with `TUNNEL_NETWORK` in `.env`) and is reachable only from `cloudflared` at `http://splittr:8080`.
- **Zero-Python OCR with 0 MB idle RAM.** The image bundles the static Go server (with embedded PWA) plus the pure-Rust `ocrs` CLI binary and its two pre-baked ONNX models (~12 MB total). Each scan spawns `ocrs` as a short-lived subprocess with concurrency = 1 and exits immediately; idle memory stays ~20–35 MB and `mem_limit: 1g` caps peak scan usage.
- **Non-root UID 10001.** Both `splittr` and `backup` run as UID/GID `10001`.

---

## One-Time Setup

### 1. Server (`/srv/splittr`)

- Install Docker with Compose v2 (`docker compose version` ≥ 2.24) and join Tailscale.
- Ensure a `deploy` user in the `docker` group owns `/srv/splittr` (or set `DEPLOY_DIR`), and add the deploy public key to `~deploy/.ssh/authorized_keys`.
- Ensure the external network shared with `cloudflared` exists (`docker network ls`; default name `web`).
- Create `/srv/splittr/.env` (`chmod 600`, owned by `deploy`, never committed to Git) for server-only configuration:

| Variable | Required | Default | Purpose |
| :--- | :--- | :--- | :--- |
| `SPLITTR_BASE_URL` | Optional | `https://splittr.gbrzeczek.dev` | Public origin (may also be set in GitHub `production` environment). |
| `TUNNEL_NETWORK` | Optional | `web` | External Docker network shared with `cloudflared`. |
| `IMAGE_TAG` | Optional | `latest` | Pin a `sha-...` or semver tag for rollback. |
| `COMPOSE_PROFILES` | Optional | *(empty)* | Set to `backup` to enable the nightly encrypted R2 backup container. |
| `RESTIC_REPOSITORY` | With `backup` | — | `s3:https://<account-id>.r2.cloudflarestorage.com/<bucket>` |
| `RESTIC_PASSWORD` | With `backup` | — | Strong encryption password (keep a copy in your password manager!). |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | With `backup` | — | Cloudflare R2 S3 API token scoped to the backup bucket only. |
| `BACKUP_AT` | Optional | `02:30` | Daily backup time in UTC (`HH:MM`). |
| `BACKUP_PING_URL` | Optional | — | Dead-man's switch URL (e.g. healthchecks.io) pinged after each backup. |

`/srv/splittr/.env.app` (mode `600`) is written automatically by GitHub Actions on every deploy from the `production` environment. Do not edit it by hand.

### 2. Cloudflare Tunnel

- Route your public hostname (e.g. `splittr.gbrzeczek.dev`) to `http://splittr:8080`.
- Keep the original `Host` header so WebAuthn and same-origin checks match `SPLITTR_BASE_URL`.
- Leave default caching: Splittr sets `Cache-Control: no-store` on `/api/*` and `private, no-store` on photos/attachments, while immutable hashed Vite assets cache cleanly.
- Verify nothing listens on public host ports; `CF-Connecting-IP` is only trusted because traffic enters solely through the tunnel.

### 3. Tailscale & GitHub Actions

In **Tailscale**:
- Allow `tag:ci` to reach only TCP port 22 on the server, and create an OAuth client with `auth_keys` write scope tagged `tag:ci`.

In **GitHub → Repository → Settings → Secrets and variables → Actions**:

| Kind | Name | Value |
| :--- | :--- | :--- |
| Secret | `TS_OAUTH_CLIENT_ID` | Tailscale OAuth client ID |
| Secret | `TS_OAUTH_SECRET` | Tailscale OAuth secret |
| Secret | `DEPLOY_SSH_KEY` | Deploy private SSH key |
| Secret | `DEPLOY_KNOWN_HOSTS` | Output of `ssh-keyscan <tailnet-host>` |
| Variable | `DEPLOY_HOST` | Server tailnet hostname (setting this enables automatic deploy) |
| Variable | `DEPLOY_USER` | `deploy` |
| Variable | `DEPLOY_DIR` | Optional; defaults to `/srv/splittr` |

In **GitHub → Environments → `production`** (restrict to `v*` tags):

| Kind | Name | Value |
| :--- | :--- | :--- |
| Variable | `SPLITTR_BASE_URL` | Public origin, e.g. `https://splittr.gbrzeczek.dev` |
| Variable | `SPLITTR_REGISTRATION_MODE` | Optional: `invite_only` (default), `open`, or `closed` |
| Secret | `RESEND_API_KEY` | Optional Resend API key (emails print to stdout if unset) |
| Variable | `MAIL_FROM` | Verified Resend sender, e.g. `Splittr <hello@example.com>` |
| Variable | `MAIL_DAILY_LIMIT` | Optional daily quota guard (default `90`) |
| Variable | `VAPID_PUBLIC_KEY` | From `docker run --rm ghcr.io/gbrzeczek/splittr vapid-keys` |
| Secret | `VAPID_PRIVATE_KEY` | Matching VAPID private key (leave both unset to disable Web Push) |
| Variable | `VAPID_SUBJECT` | Contact `mailto:you@example.com` or `https://...` |

---

## Deploying & Rolling Back

Push a semver tag (e.g. `git tag v1.0.0 && git push origin v1.0.0`) or trigger `.github/workflows/docker.yml` manually.

### Smoke test after first deploy

1. `docker compose ps` shows `splittr` as `(healthy)`.
2. `GET https://<domain>/api/health` returns `{"ok":true}`.
3. Sign up, create a group, add an expense, and test **Scan receipt** on a receipt photo.
4. Confirm offline mode works (airplane mode → add expense → reconnect → syncs cleanly).
5. If backups are enabled, run `docker compose exec backup backup.sh` and perform a restore check below.

### Rollback

Set `IMAGE_TAG=sha-<previous-commit>` in `/srv/splittr/.env` and run `docker compose up -d`.

---

## Backups & Restore Runbook

### Automated encrypted backups (restic → R2)

When `COMPOSE_PROFILES=backup` is set in `/srv/splittr/.env`, the `backup` container runs `backup.sh` nightly at `BACKUP_AT` (UTC):
1. Creates an atomic, WAL-safe copy of `/var/lib/splittr/db/splittr.db` via `sqlite3 ... "PRAGMA busy_timeout=10000; VACUUM INTO '/tmp/backup/splittr.db';"`.
2. Runs `PRAGMA quick_check;` on the snapshot before uploading.
3. Encrypts and uploads the database snapshot and `/var/lib/splittr/media` with `restic`.
4. Prunes old snapshots (`--keep-daily 7 --keep-weekly 4 --keep-monthly 3 --prune`).
5. Updates `/state/last-success` (container becomes unhealthy if > 48 h old) and pings `BACKUP_PING_URL` if configured.

Run a backup manually or list snapshots:
```bash
cd /srv/splittr
docker compose exec backup backup.sh
docker compose exec backup restic snapshots
```

### Restore drill (into a scratch directory, without touching production)

```bash
cd /srv/splittr
set -a; . ./.env; set +a
mkdir -p /tmp/splittr-restore && chown 10001:10001 /tmp/splittr-restore
docker run --rm --user 10001:10001 \
  -e RESTIC_REPOSITORY -e RESTIC_PASSWORD \
  -e AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  -e RESTORE_DIR=/restore \
  -v /tmp/splittr-restore:/restore \
  ghcr.io/gbrzeczek/splittr-backup restore.sh
```

`restore.sh` extracts `db/splittr.db` and `media/`, runs `PRAGMA integrity_check;`, and prints row counts (`users`, `groups`, `expenses`, `settlements`, `attachments`). To restore production after data loss: stop `splittr` (`docker compose stop splittr`), replace `/var/lib/splittr/db/splittr.db` (removing any stale `-wal`/`-shm` files) and `/var/lib/splittr/media` inside the volume owned by `10001:10001`, then run `docker compose up -d`.

### Manual local backup (without R2)

Even without the `backup` service, you can take an online consistent SQLite backup at any time:
```bash
docker run --rm --user 10001:10001 \
  -v splittr_splittr-data:/var/lib/splittr \
  -v "$PWD/backups:/out" \
  alpine:3.21 sh -c 'apk add --no-cache sqlite >/dev/null && sqlite3 /var/lib/splittr/db/splittr.db "PRAGMA busy_timeout=10000; VACUUM INTO '\''/out/splittr-$(date -u +%Y%m%dT%H%M%SZ).db'\'';"'
```
