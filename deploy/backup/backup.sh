#!/bin/sh
# One online backup: creates a consistent snapshot of the WAL-mode SQLite
# database using `VACUUM INTO`, bundles uploaded media, encrypts and uploads
# with restic, and prunes old snapshots (7 daily, 4 weekly, 3 monthly).
# Records the Unix timestamp of success for Docker's healthcheck and optionally
# pings BACKUP_PING_URL (dead-man's switch).
set -eu
: "${RESTIC_REPOSITORY:?}" "${RESTIC_PASSWORD:?}"
db_path="${SPLITTR_DB_PATH:-/var/lib/splittr/db/splittr.db}"
media_dir="${SPLITTR_MEDIA_DIR:-/var/lib/splittr/media}"
state="${STATE_DIR:-/state}"
work=/tmp/backup
export RESTIC_CACHE_DIR="${RESTIC_CACHE_DIR:-$state/cache}"

rm -rf "$work"
mkdir -p "$work" "$state"
trap 'rm -rf "$work"' EXIT

if [ ! -f "$db_path" ]; then
  echo "backup: database not found at $db_path" >&2
  exit 1
fi

restic cat config >/dev/null 2>&1 || restic init

# Online atomic snapshot safe alongside active WAL writers.
sqlite3 "$db_path" "PRAGMA busy_timeout=10000; VACUUM INTO '$work/splittr.db';"

# Verify the snapshot before uploading.
check="$(sqlite3 "$work/splittr.db" "PRAGMA quick_check;")"
if [ "$check" != "ok" ]; then
  echo "backup: snapshot integrity check failed: $check" >&2
  exit 1
fi

if [ -d "$media_dir" ]; then
  restic backup --host splittr --tag nightly --group-by host,tags "$work/splittr.db" "$media_dir"
else
  restic backup --host splittr --tag nightly --group-by host,tags "$work/splittr.db"
fi

restic forget --host splittr --tag nightly --group-by host,tags \
  --keep-daily 7 --keep-weekly 4 --keep-monthly 3 --prune

date -u +%s > "$state/last-success"
echo "backup: done at $(date -u +%FT%TZ)"
if [ -n "${BACKUP_PING_URL:-}" ]; then
  wget -q -T 10 -O /dev/null "$BACKUP_PING_URL" || echo "backup: ping failed" >&2
fi
