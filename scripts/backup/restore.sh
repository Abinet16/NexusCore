#!/bin/sh
# NexusCore restore (docs/OPERATIONS.md §4). Restores a backup directory made by backup.sh into a Postgres instance.
#   NEXUS_RESTORE_CONFIRM=yes restore.sh <backup-dir>
# Target (see lib.sh): NEXUS_PG_CONTAINER or PG* env; superuser. The target must be a NEW/empty instance or one whose
# `nexuscore` database you intend to replace: the dump is applied with --clean --if-exists in ONE transaction, so a
# failure leaves the database as it was.
#
#   NEXUS_RESTORE_GLOBALS=yes      apply globals.sql first (roles/role settings) — for a bare instance that did not run
#                                  infra/postgres-init/01-schemas.sql. Roles come back WITHOUT passwords.
#   NEXUS_RESTORE_REAPPLY_INIT=yes after the restore, run infra/postgres-init/01-schemas.sql (idempotent): sets the role
#                                  passwords from NEXUS_*_DB_PASSWORD and re-applies grants. Needs those 4 env vars.
#   NEXUS_AGE_IDENTITY=<file>      private key to decrypt *.age artifacts first (to a temp dir)
# Redis and file artifacts are NOT restored by this script (different targets): see OPERATIONS.md §4.3-4.4.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

src=${1:?usage: NEXUS_RESTORE_CONFIRM=yes restore.sh <backup-dir>}
[ "${NEXUS_RESTORE_CONFIRM:-}" = yes ] || die "refusing to restore: set NEXUS_RESTORE_CONFIRM=yes (target: ${NEXUS_PG_CONTAINER:-${PGHOST:-local socket}} / $NEXUS_PG_DB)"
[ -d "$src" ] || die "not a directory: $src"
started=$(date +%s)

if ls "$src"/*.age >/dev/null 2>&1; then
  [ -n "${NEXUS_AGE_IDENTITY:-}" ] || die "encrypted backup: set NEXUS_AGE_IDENTITY"
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  for f in "$src"/*.age; do age -d -i "$NEXUS_AGE_IDENTITY" -o "$tmp/$(basename "${f%.age}")" "$f"; done
  cp "$src/SHA256SUMS" "$tmp/" 2>/dev/null || true
  src=$tmp
fi

log "verifying checksums"
( cd "$src" && if command -v sha256sum >/dev/null 2>&1; then sha256sum -c SHA256SUMS >/dev/null; else shasum -a 256 -c SHA256SUMS >/dev/null; fi ) ||
  die "checksum mismatch: the backup is corrupt or incomplete"

if [ "${NEXUS_RESTORE_GLOBALS:-no}" = yes ]; then
  log "applying globals.sql (roles already present only produce notices/errors that are ignored)"
  pg psql -X -U "$NEXUS_PG_USER" -d postgres -q < "$src/globals.sql" > /dev/null 2>&1 || true
fi

if [ "$(psql_q postgres "SELECT count(*) FROM pg_database WHERE datname = '$NEXUS_PG_DB'")" = 0 ]; then
  log "creating database $NEXUS_PG_DB"
  psql_q postgres "CREATE DATABASE $NEXUS_PG_DB" >/dev/null
fi

log "pg_restore -> $NEXUS_PG_DB (single transaction)"
pg pg_restore -U "$NEXUS_PG_USER" -d "$NEXUS_PG_DB" --clean --if-exists --single-transaction --exit-on-error < "$src/nexuscore.dump"

if [ "${NEXUS_RESTORE_REAPPLY_INIT:-no}" = yes ]; then
  init="$here/../../infra/postgres-init/01-schemas.sql"
  log "re-applying role passwords and grants ($init)"
  for v in NEXUS_MIGRATOR_CORE_DB_PASSWORD NEXUS_MIGRATOR_BILLING_DB_PASSWORD NEXUS_CORE_DB_PASSWORD NEXUS_BILLING_DB_PASSWORD; do
    eval "[ -n \"\${$v:-}\" ]" || die "$v is not set"
  done
  if [ -n "${NEXUS_PG_CONTAINER:-}" ]; then
    docker exec -i -e NEXUS_MIGRATOR_CORE_DB_PASSWORD="$NEXUS_MIGRATOR_CORE_DB_PASSWORD" \
      -e NEXUS_MIGRATOR_BILLING_DB_PASSWORD="$NEXUS_MIGRATOR_BILLING_DB_PASSWORD" \
      -e NEXUS_CORE_DB_PASSWORD="$NEXUS_CORE_DB_PASSWORD" -e NEXUS_BILLING_DB_PASSWORD="$NEXUS_BILLING_DB_PASSWORD" \
      "$NEXUS_PG_CONTAINER" psql -X -v ON_ERROR_STOP=1 -U "$NEXUS_PG_USER" -d "$NEXUS_PG_DB" -q < "$init"
  else
    psql -X -v ON_ERROR_STOP=1 -U "$NEXUS_PG_USER" -d "$NEXUS_PG_DB" -q -f "$init"
  fi
fi

log "restore OK in $(($(date +%s) - started)) s — now run: scripts/backup/verify.sh $1"
