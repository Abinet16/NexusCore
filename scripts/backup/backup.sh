#!/bin/sh
# NexusCore backup (docs/OPERATIONS.md §1-3). One timestamped directory per run under NEXUS_BACKUP_DIR:
#
#   <UTC>/nexuscore.dump     pg_dump -Fc of the whole `nexuscore` database: schemas core + billing, data, indexes,
#                            RLS policies + FORCE flags, ownership, GRANTs and default privileges (no --no-owner/--no-acl)
#   <UTC>/globals.sql        pg_dumpall --globals-only --no-role-passwords: the four nexus_* roles + their role settings
#                            (search_path). Passwords are NOT included: they come from the secret store (01-schemas.sql)
#   <UTC>/redis.rdb          optional (NEXUS_REDIS_URL or NEXUS_REDIS_CONTAINER): RDB snapshot (queues + caches)
#   <UTC>/files-<n>.tgz      optional (NEXUS_BACKUP_PATHS): invoice PDFs, audit exports (host paths / mounted volumes)
#   <UTC>/manifest.txt       versions, policy/FORCE counts, exact row counts per table (used by verify.sh)
#   <UTC>/SHA256SUMS         checksums of everything above (checked by restore.sh / verify.sh)
#
# Environment (all optional unless noted):
#   NEXUS_BACKUP_DIR            destination root, default ./backups
#   NEXUS_PG_CONTAINER | PG*    see lib.sh (superuser required)
#   NEXUS_PG_DB                 default nexuscore
#   NEXUS_REDIS_URL             redis://:password@host:6379   (needs redis-cli)   |  NEXUS_REDIS_CONTAINER=<name>
#   NEXUS_BACKUP_PATHS          space-separated directories to tar (e.g. "/data/invoices /data/audit-exports")
#   NEXUS_BACKUP_ROWCOUNTS      yes (default) | no  — exact row counts for the manifest (full scan per table)
#   NEXUS_BACKUP_AGE_RECIPIENT  age public key (`age1...`): encrypt every artifact to <file>.age, delete plaintext (needs `age`)
#   NEXUS_BACKUP_UPLOAD_CMD     run after a successful backup with the directory as $1, e.g.
#                               'rclone copy "$1" offsite:nexuscore-backups/$(basename "$1")'
#   NEXUS_BACKUP_RETENTION      "7 4 12" (daily weekly monthly) — when set, prune.sh runs after the backup
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

root=${NEXUS_BACKUP_DIR:-./backups}
stamp=$(date -u +%Y%m%dT%H%M%SZ)
dest="$root/$stamp"
mkdir -p "$dest"
chmod 700 "$dest" 2>/dev/null || true
trap 'rc=$?; [ $rc -ne 0 ] && { log "backup FAILED (rc=$rc); removing partial $dest"; rm -rf "$dest"; }; exit $rc' EXIT
started=$(date +%s)
umask 077

log "pg_dump $NEXUS_PG_DB -> $dest/nexuscore.dump"
pg pg_dump -U "$NEXUS_PG_USER" -d "$NEXUS_PG_DB" -Fc --compress=6 > "$dest/nexuscore.dump"
[ -s "$dest/nexuscore.dump" ] || die "empty pg_dump output"

log "pg_dumpall --globals-only (roles without passwords)"
pg pg_dumpall -U "$NEXUS_PG_USER" --globals-only --no-role-passwords > "$dest/globals.sql"

if [ -n "${NEXUS_REDIS_CONTAINER:-}" ]; then
  log "redis RDB snapshot via container $NEXUS_REDIS_CONTAINER"
  # shellcheck disable=SC2016
  docker exec "$NEXUS_REDIS_CONTAINER" sh -c 'f=$(mktemp); if [ -n "${REDIS_PASSWORD:-}" ]; then export REDISCLI_AUTH="$REDIS_PASSWORD"; fi; redis-cli --rdb "$f" >/dev/null 2>&1 && cat "$f"; rm -f "$f"' > "$dest/redis.rdb" ||
    die "redis snapshot failed (password-protected Redis: use NEXUS_REDIS_URL from the host)"
elif [ -n "${NEXUS_REDIS_URL:-}" ]; then
  log "redis RDB snapshot via redis-cli"
  redis-cli -u "$NEXUS_REDIS_URL" --rdb "$dest/redis.rdb" >/dev/null || die "redis snapshot failed"
fi

n=0
for p in ${NEXUS_BACKUP_PATHS:-}; do
  n=$((n + 1))
  [ -d "$p" ] || die "NEXUS_BACKUP_PATHS entry is not a directory: $p"
  log "tar $p -> files-$n.tgz"
  tar -C "$(dirname "$p")" -czf "$dest/files-$n.tgz" "$(basename "$p")"
  printf 'files-%s.tgz=%s\n' "$n" "$p" >> "$dest/files.map"
done

{
  echo "created_utc=$stamp"
  echo "host=$(hostname)"
  echo "pg_server=$(psql_q "$NEXUS_PG_DB" 'SHOW server_version')"
  echo "pg_dump_tool=$(pg pg_dump --version)"
  echo "database=$NEXUS_PG_DB"
  echo "policies=$(rls_policy_count "$NEXUS_PG_DB")"
  echo "forced_rls_tables=$(rls_forced_count "$NEXUS_PG_DB")"
  echo "migrations_core=$(migrations_applied "$NEXUS_PG_DB" core)"
  echo "migrations_billing=$(migrations_applied "$NEXUS_PG_DB" billing)"
  if [ "${NEXUS_BACKUP_ROWCOUNTS:-yes}" = yes ]; then
    rowcounts "$NEXUS_PG_DB" | while IFS="$(printf '\t')" read -r t c; do echo "rows.$t=$c"; done
  fi
} > "$dest/manifest.txt"

if [ -n "${NEXUS_BACKUP_AGE_RECIPIENT:-}" ]; then
  command -v age >/dev/null 2>&1 || die "NEXUS_BACKUP_AGE_RECIPIENT set but \`age\` is not installed"
  for f in "$dest"/*; do
    case "$f" in *.age) continue ;; esac
    age -r "$NEXUS_BACKUP_AGE_RECIPIENT" -o "$f.age" "$f" && rm -f "$f"
  done
  log "artifacts encrypted with age"
fi

( cd "$dest" && find . -type f ! -name SHA256SUMS | sort | sed 's|^\./||' | while IFS= read -r f; do
    if command -v sha256sum >/dev/null 2>&1; then sha256sum "$f"; else shasum -a 256 "$f"; fi
  done > SHA256SUMS )

size=$(du -sk "$dest" | cut -f1)
log "backup OK: $dest (${size} KiB, $(($(date +%s) - started)) s)"

if [ -n "${NEXUS_BACKUP_UPLOAD_CMD:-}" ]; then
  log "offsite upload hook"
  sh -c "$NEXUS_BACKUP_UPLOAD_CMD" upload "$dest" || die "upload hook failed (local backup kept at $dest)"
fi
if [ -n "${NEXUS_BACKUP_RETENTION:-}" ]; then
  # shellcheck disable=SC2086
  "$here/prune.sh" "$root" $NEXUS_BACKUP_RETENTION
fi
trap - EXIT
echo "$dest"
