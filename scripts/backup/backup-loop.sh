#!/bin/sh
# Cron-like loop for the optional `backup` Compose service (infra/compose/docker-compose.prod.yml, profile `backup`).
# Runs backup.sh (+ prune.sh via NEXUS_BACKUP_RETENTION) every NEXUS_BACKUP_INTERVAL_SECONDS (default 86400), the first
# time after NEXUS_BACKUP_INITIAL_DELAY_SECONDS (default 60). A failed run is logged and retried at the next interval;
# the service healthcheck (`healthcheck.sh`) turns red when the newest backup is older than 2 intervals.
set -u
here=$(cd "$(dirname "$0")" && pwd)
interval=${NEXUS_BACKUP_INTERVAL_SECONDS:-86400}
sleep "${NEXUS_BACKUP_INITIAL_DELAY_SECONDS:-60}"
while :; do
  "$here/backup.sh" || echo "backup run failed" >&2
  sleep "$interval"
done
