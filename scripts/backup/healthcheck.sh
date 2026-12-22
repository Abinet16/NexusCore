#!/bin/sh
# Healthy while the newest backup directory is younger than 2 backup intervals (Compose `backup` service).
set -eu
root=${NEXUS_BACKUP_DIR:-/backups}
interval=${NEXUS_BACKUP_INTERVAL_SECONDS:-86400}
latest=$(ls -1 "$root" 2>/dev/null | grep -E '^[0-9]{8}T[0-9]{6}Z$' | sort | tail -n 1 || true)
if [ -z "$latest" ]; then
  # No backup yet: tolerate until the first run is due (container uptime < initial delay + interval)
  [ "$(cut -d. -f1 /proc/uptime)" -lt $((interval + ${NEXUS_BACKUP_INITIAL_DELAY_SECONDS:-60} + 600)) ]
  exit $?
fi
[ -f "$root/$latest/SHA256SUMS" ] && [ -n "$(find "$root/$latest" -name SHA256SUMS -mmin "-$((2 * interval / 60))")" ]
