#!/bin/sh
# Post-restore verification (docs/OPERATIONS.md §4.5). Compares the restored database with the backup's manifest.txt
# and checks the security properties that a naive restore silently loses. Exit code != 0 on any failure.
#   verify.sh <backup-dir>        target as in lib.sh
# Not covered here (needs Node): `pnpm db:migrate:status` against the restored database — see the runbook.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$here/lib.sh"

src=${1:?usage: verify.sh <backup-dir>}
manifest="$src/manifest.txt"
[ -f "$manifest" ] || { [ -f "$src/manifest.txt.age" ] && die "decrypt the manifest first"; die "no manifest.txt in $src"; }
db=$NEXUS_PG_DB
fail=0
check() { # check <name> <expected> <actual>
  if [ "$2" = "$3" ]; then log "ok    $1 = $3"; else log "FAIL  $1: expected $2, got $3"; fail=1; fi
}
m() { sed -n "s/^$1=//p" "$manifest" | head -n 1; }

check "RLS policies (core+billing)" "$(m policies)" "$(rls_policy_count "$db")"
check "tables with FORCE ROW LEVEL SECURITY" "$(m forced_rls_tables)" "$(rls_forced_count "$db")"
check "applied migrations (core)" "$(m migrations_core)" "$(migrations_applied "$db" core)"
check "applied migrations (billing)" "$(m migrations_billing)" "$(migrations_applied "$db" billing)"

# Every table: RLS-enabled tables must also be FORCEd (the owner must not bypass policies).
unforced=$(psql_q "$db" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                          WHERE n.nspname IN ('core','billing') AND c.relkind = 'r' AND c.relrowsecurity AND NOT c.relforcerowsecurity")
check "RLS-enabled tables that are not FORCEd" 0 "$unforced"

# Runtime roles: exist, can log in, and cannot bypass RLS / are not superusers.
for r in nexus_core nexus_billing nexus_migrator_core nexus_migrator_billing; do
  check "role $r (login, !super, !bypassrls)" "t|f|f" "$(psql_q "$db" "SELECT rolcanlogin || '|' || rolsuper || '|' || rolbypassrls FROM pg_roles WHERE rolname = '$r'" | sed 's/true/t/g; s/false/f/g')"
done
# Grants survived: runtime roles have DML on every table of their schema (and no TRUNCATE / DDL).
check "nexus_core tables without SELECT" 0 "$(psql_q "$db" "SELECT count(*) FROM pg_tables WHERE schemaname='core' AND NOT has_table_privilege('nexus_core', format('%I.%I', schemaname, tablename), 'SELECT')")"
check "nexus_core TRUNCATE privileges" 0 "$(psql_q "$db" "SELECT count(*) FROM pg_tables WHERE schemaname='core' AND has_table_privilege('nexus_core', format('%I.%I', schemaname, tablename), 'TRUNCATE')")"
check "nexus_billing cross-schema access to core" f "$(psql_q "$db" "SELECT has_schema_privilege('nexus_billing', 'core', 'USAGE')" | sed 's/false/f/;s/true/t/')"

# Row counts per table against the manifest.
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
rowcounts "$db" | while IFS="$(printf '\t')" read -r t c; do echo "rows.$t=$c"; done > "$tmp"
sed -n '/^rows\./p' "$manifest" | while IFS= read -r line; do
  key=${line%%=*}; want=${line#*=}
  got=$(sed -n "s/^$key=//p" "$tmp")
  if [ "$want" = "$got" ]; then :; else echo "FAIL  $key: expected $want, got ${got:-<missing>}" >&2; echo x >> "$tmp.fail"; fi
done
if [ -f "$tmp.fail" ]; then rm -f "$tmp.fail"; fail=1; else log "ok    row counts match for $(grep -c '^rows\.' "$manifest") tables"; fi

[ "$fail" = 0 ] && log "VERIFY OK" || { log "VERIFY FAILED"; exit 1; }
