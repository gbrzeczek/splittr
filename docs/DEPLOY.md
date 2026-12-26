# Deploying Splittr

Production deployment and backup runbook for running Splittr on a self-hosted server behind Cloudflare Tunnel.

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
GitHub Actions (v* tag)    ── Tailscale SSH              ──▶ homelab-deploy (compose up --wait)
```

- **No published host ports.** `splittr` joins the external Docker network `web` (override with the `TUNNEL_NETWORK` variable) and is reachable only from `cloudflared` at `http://splittr:8080`.
- **Zero-Python OCR with 0 MB idle RAM.** The image bundles the static Go server (with embedded PWA) plus the pure-Rust `ocrs` CLI binary and its two pre-baked ONNX models (~12 MB total). Each scan spawns `ocrs` as a short-lived subprocess with concurrency = 1 and exits immediately; idle memory stays ~20–35 MB and `mem_limit: 1g` caps peak scan usage.
- **Non-root UID 10001.** Both `splittr` and `backup` run as UID/GID `10001`.

---

## One-Time Setup

### 1. Server

The server needs Docker with Compose v2, Tailscale SSH, a `deploy` user in the `docker` group, and the external network shared with `cloudflared` (default name `web`). The deploy creates everything else:

| Path | Contents |
| :--- | :--- |
| `/opt/apps/splittr/current/` | The running release: `deploy/` from this repository plus a generated `.env` (mode `600`). Do not edit by hand; every deploy replaces it. |
| `/opt/apps/splittr/previous/` | The release before it, for rollback. |
| Volume `splittr_splittr-data` | The database and media. The name comes from the compose project `splittr`; **never change the project name**, or the app starts with an empty volume. |

### 2. Cloudflare Tunnel

- Route your public hostname (e.g. `splittr.gbrzeczek.dev`) to `http://splittr:8080`.
- Keep the original `Host` header so WebAuthn and same-origin checks match `SPLITTR_BASE_URL`.
- Leave default caching: Splittr sets `Cache-Control: no-store` on `/api/*` and `private, no-store` on photos/attachments, while immutable hashed Vite assets cache cleanly.
- Verify nothing listens on public host ports; `CF-Connecting-IP` is only trusted because traffic enters solely through the tunnel.

### 3. GitHub

There are no deploy secrets. The shared workflows in [gbrzeczek/homelab-actions](https://github.com/gbrzeczek/homelab-actions) join the tailnet through Tailscale workload identity federation and log in through Tailscale SSH.

The variables and secrets of the `production` environment become `/opt/apps/splittr/current/.env`. Repository-level secrets are not included. Values can't contain newlines (including a trailing one) or single quotes; the deploy fails before changing anything if one does.

In **GitHub → Settings → Environments → `production`** (restrict deployments to `v*` tags):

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
| Variable | `TUNNEL_NETWORK` | Optional: external Docker network shared with `cloudflared` (default `web`) |
| Variable | `COMPOSE_PROFILES` | Set to `backup` to enable the nightly encrypted R2 backup container |
| Variable | `RESTIC_REPOSITORY` | With `backup`: `s3:https://<account-id>.r2.cloudflarestorage.com/<bucket>` |
| Secret | `RESTIC_PASSWORD` | With `backup`: strong encryption password (keep a copy in your password manager!) |
| Secret | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | With `backup`: Cloudflare R2 S3 API token scoped to the backup bucket only |
| Variable | `BACKUP_AT` | Optional daily backup time in UTC (`HH:MM`, default `02:30`) |
| Secret | `BACKUP_PING_URL` | Optional dead-man's switch URL (e.g. healthchecks.io) pinged after each backup |

Changes to these take effect on the next deploy.

---

## Deploying & Rolling Back

Push a semver tag on `main` (e.g. `git tag v1.0.0 && git push origin v1.0.0`). `.github/workflows/docker.yml` builds both images tagged with the commit SHA and ships `deploy/` to the server. There it pulls the images, moves `current/` to `previous/`, and runs `docker compose up -d --wait`. If the containers aren't healthy within 180 s, it rolls back to `previous/` and the job fails with the logs.

To redeploy a release: Actions → Docker → Run workflow, with the tag selected under "Use workflow from".

### Smoke test after first deploy

1. `docker compose -p splittr ps` shows `splittr` as `(healthy)`.
2. `GET https://<domain>/api/health` returns `{"ok":true}`.
3. Sign up, create a group, add an expense, and test **Scan receipt** on a receipt photo.
4. Confirm offline mode works (airplane mode → add expense → reconnect → syncs cleanly).
5. If backups are enabled, run `docker compose -p splittr exec backup backup.sh` and perform a restore check below.

### Rollback

Redeploy the older tag as above (releases from `v0.1.30` and earlier predate this workflow and can't be redeployed that way). By hand on the server, swapping to the release before:

```bash
cd /opt/apps/splittr && mv current x && mv previous current && mv x previous
docker compose -p splittr --project-directory current -f current/docker-compose.yml up -d --wait
```

A rollback, manual or automatic, does not undo database migrations: the older version runs on the migrated database. Take a manual backup (below) before releasing a migration.

---

## Backups & Restore Runbook

### Automated encrypted backups (restic → R2)

When `COMPOSE_PROFILES=backup` is set in the `production` environment, the `backup` container runs `backup.sh` nightly at `BACKUP_AT` (UTC):
1. Creates an atomic, WAL-safe copy of `/var/lib/splittr/db/splittr.db` via `sqlite3 ... "PRAGMA busy_timeout=10000; VACUUM INTO '/tmp/backup/splittr.db';"`.
2. Runs `PRAGMA quick_check;` on the snapshot before uploading.
3. Encrypts and uploads the database snapshot and `/var/lib/splittr/media` with `restic`.
4. Prunes old snapshots (`--keep-daily 7 --keep-weekly 4 --keep-monthly 3 --prune`).
5. Updates `/state/last-success` (the container becomes unhealthy 48 h after its last success or its start, whichever is later) and pings `BACKUP_PING_URL` if configured.

Run a backup manually or list snapshots:
```bash
docker compose -p splittr exec backup backup.sh
docker compose -p splittr exec backup restic snapshots
```

### Restore drill (into a scratch directory, without touching production)

```bash
set -a; . /opt/apps/splittr/current/.env; set +a
mkdir -m 777 /tmp/splittr-restore
docker run --rm --user 10001:10001 \
  -e RESTIC_REPOSITORY -e RESTIC_PASSWORD \
  -e AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" -e AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" \
  -e RESTORE_DIR=/restore \
  -v /tmp/splittr-restore:/restore \
  "ghcr.io/gbrzeczek/splittr-backup:$IMAGE_TAG" restore.sh
```

`restore.sh` extracts `db/splittr.db` and `media/`, runs `PRAGMA integrity_check;`, and prints row counts (`users`, `groups`, `expenses`, `settlements`, `attachments`). To restore production after data loss: stop `splittr` (`docker compose -p splittr stop splittr`), replace `/var/lib/splittr/db/splittr.db` (removing any stale `-wal`/`-shm` files) and `/var/lib/splittr/media` inside the volume owned by `10001:10001`, then run `docker compose -p splittr start splittr`.

### Manual backup (without R2)

Works at any time while the app runs, with or without the `backup` service. On the server:

```bash
ts=$(date -u +%Y%m%dT%H%M%SZ); out=~/splittr-backup-$ts; mkdir -m 777 "$out"
docker run --rm -v splittr_splittr-data:/var/lib/splittr -v "$out":/out alpine:3.21 sh -c '
  apk add --no-cache sqlite su-exec >/dev/null &&
  su-exec 10001:10001 sqlite3 /var/lib/splittr/db/splittr.db "PRAGMA busy_timeout=10000; VACUUM INTO '\''/out/splittr.db'\'';" &&
  sqlite3 /out/splittr.db "PRAGMA integrity_check;" &&
  tar -C /var/lib/splittr -czf /out/media.tar.gz media'
chmod 700 "$out"; ls -l "$out"
```

It must print `10000` (the timeout) and then `ok`. The container installs packages as root, but opens the live database as UID `10001`, so SQLite never leaves root-owned files the app can't open.

Then copy it off the server and check the copy, from your own machine:

```bash
scp -r 'deploy@debianhome:splittr-backup-*' .
for d in splittr-backup-*; do
  sqlite3 "$d/splittr.db" 'PRAGMA integrity_check; SELECT count(*) FROM expenses;'
  tar -tzf "$d/media.tar.gz" >/dev/null && echo "media ok"
done
```
