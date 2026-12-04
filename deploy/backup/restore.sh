#!/bin/sh
# Restores a restic snapshot (default: latest) into RESTORE_DIR for a restore
# drill or disaster recovery, and verifies SQLite integrity + row counts.
#
# Usage: restore.sh [snapshot-id]
set -eu
: "${RESTIC_REPOSITORY:?}" "${RESTIC_PASSWORD:?}"
snapshot="${1:-latest}"
dir="${RESTORE_DIR:-/restore}"
export RESTIC_CACHE_DIR="${RESTIC_CACHE_DIR:-/tmp/restic-cache}"

mkdir -p "$dir"
restic snapshots --host splittr
rm -rf "$dir/raw" "$dir/db" "$dir/media"
restic restore "$snapshot" --host splittr --target "$dir/raw"

snap_db="$dir/raw/tmp/backup/splittr.db"
[ -f "$snap_db" ] || { echo "restore: no splittr.db in snapshot" >&2; exit 1; }

mkdir -p "$dir/db"
mv "$snap_db" "$dir/db/splittr.db"

media="$(find "$dir/raw" -maxdepth 5 -type d -name media | head -n 1 || true)"
if [ -n "$media" ]; then
  mv "$media" "$dir/media"
else
  mkdir -p "$dir/media"
fi
rm -rf "$dir/raw"

check="$(sqlite3 "$dir/db/splittr.db" "PRAGMA integrity_check;")"
echo "restore: sqlite integrity_check = $check"
[ "$check" = "ok" ] || exit 1

sqlite3 "$dir/db/splittr.db" \
  "SELECT 'users=' || (SELECT count(*) FROM users) || ' groups=' || (SELECT count(*) FROM groups) || ' expenses=' || (SELECT count(*) FROM expenses) || ' settlements=' || (SELECT count(*) FROM settlements) || ' attachments=' || (SELECT count(*) FROM attachments);"
echo "restore: $(find "$dir/media" -type f | wc -l | tr -d ' ') media file(s) in $dir/media"
