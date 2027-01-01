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

homelab-backup (nightly, pre-deploy) ── VACUUM INTO + media ──▶ restic (encrypted) ──▶ Cloudflare R2
GitHub Actions (v* tag)    ── Tailscale SSH              ──▶ homelab-deploy (compose up --wait)
```

- **No published host ports.** `splittr` joins the external Docker network `web` (override with the `TUNNEL_NETWORK` variable) and is reachable only from `cloudflared` at `http://splittr:8080`.
- **Zero-Python OCR with 0 MB idle RAM.** The image bundles the static Go server (with embedded PWA) plus the pure-Rust `ocrs` CLI binary and its two pre-baked ONNX models (~12 MB total). Each scan spawns `ocrs` as a short-lived subprocess with concurrency = 1 and exits immediately; idle memory stays ~20–35 MB and `mem_limit: 1g` caps peak scan usage.
- **Non-root UID 10001.** `splittr` runs as UID/GID `10001`.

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
| Variable | `OTEL_EXPORTER_OTLP_ENDPOINT` | Optional: OpenTelemetry Collector for logs, traces and metrics, such as `http://collector:4318` |
| Variable | `TUNNEL_NETWORK` | Optional: external Docker network shared with `cloudflared` (default `web`) |

Changes to these take effect on the next deploy.

---

## Deploying & Rolling Back

Push a semver tag on `main` (e.g. `git tag v1.0.0 && git push origin v1.0.0`). `.github/workflows/docker.yml` builds the image tagged with the commit SHA and ships `deploy/` to the server. There it pulls the image, makes a backup (the deploy stops if that fails), moves `current/` to `previous/`, and runs `docker compose up -d --wait`. If the containers aren't healthy within 180 s, it rolls back to `previous/` and the job fails with the logs.

To redeploy a release: Actions → Docker → Run workflow, with the tag selected under "Use workflow from".

### Smoke test after first deploy

1. `docker compose -p splittr ps` shows `splittr` as `(healthy)`.
2. `GET https://<domain>/api/health` returns `{"ok":true}`.
3. Sign up, create a group, add an expense, and test **Scan receipt** on a receipt photo.
4. Confirm offline mode works (airplane mode → add expense → reconnect → syncs cleanly).
5. Make a backup and test it (below).

### Rollback

Redeploy the older tag as above (releases from `v0.1.30` and earlier predate this workflow and can't be redeployed that way). By hand on the server, swapping to the release before:

```bash
cd /opt/apps/splittr && mv current x && mv previous current && mv x previous
docker compose -p splittr --project-directory current -f current/docker-compose.yml up -d --wait
```

A rollback, manual or automatic, does not undo database migrations: the older version runs on the migrated database. Every deploy starts with a backup, and the job log shows its ID; to go back to that data, restore it (below).

---

## Backups & Restore Runbook

The server's shared [homelab-backup](https://github.com/gbrzeczek/homelab/blob/main/backup/README.md) service backs up the database and media, encrypted, to Cloudflare R2: nightly and before each deploy. It reads the `homelab.backup.*` labels in `deploy/docker-compose.yml`, so Splittr has no backup code or credentials. It keeps about three months, tests a restore every 30 days, and alerts when a backup fails.

On the server:

```bash
sudo docker exec homelab-backup homelab-backup status        # last backup and restore test
sudo docker exec homelab-backup homelab-backup run splittr   # back up now
sudo docker exec homelab-backup homelab-backup test splittr  # restore test; production is untouched
```

### Restore production

1. Back up the current state (`run splittr`, above), then get the backup you want. `list splittr` shows the IDs; without one, `export` takes the newest:
   ```bash
   umask 077; mkdir restore && cd restore
   sudo docker exec homelab-backup homelab-backup export splittr <id> | tar -x
   ```
   The database copy is under `splittr-files/sqlite-snapshots/`, the media under `splittr-files/var/lib/splittr/media/`.
2. `sudo docker compose -p splittr stop splittr`.
3. In the volume, replace `/var/lib/splittr/db/splittr.db`, delete any `splittr.db-wal` and `splittr.db-shm`, and replace `/var/lib/splittr/media`. Everything must be owned by `10001:10001`.
4. `sudo docker compose -p splittr start splittr`, then run the smoke test above.
