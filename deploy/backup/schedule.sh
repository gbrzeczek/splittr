#!/bin/sh
# Runs backup.sh every day at BACKUP_AT (HH:MM, UTC; default 02:30).
set -eu
date -u +%s > /tmp/started # read by the healthcheck in docker-compose.yml
at="${BACKUP_AT:-02:30}"
target=$(( ${at%%:*} * 3600 + ${at##*:} * 60 ))
while true; do
  now=$(( $(date -u +%H | sed 's/^0//;s/^$/0/') * 3600 + $(date -u +%M | sed 's/^0//;s/^$/0/') * 60 + $(date -u +%S | sed 's/^0//;s/^$/0/') ))
  wait=$(( (target - now + 86400) % 86400 ))
  [ "$wait" -eq 0 ] && wait=86400
  echo "backup: next run in ${wait}s"
  sleep "$wait"
  backup.sh || echo "backup: FAILED" >&2
done
