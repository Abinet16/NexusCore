# shellcheck shell=sh
# Shared helpers for scripts/backup/*.sh (POSIX sh; works with busybox, dash, bash, macOS sh). Sourced, not executed.
#
# Postgres access (pick one):
#   * libpq environment:   PGHOST / PGPORT / PGUSER / PGPASSWORD (or PGPASSFILE) — tools must be on PATH
#   * a running container: NEXUS_PG_CONTAINER=<name>  (tools run inside it via `docker exec`, local socket, no password)
# The role MUST be a superuser (or have BYPASSRLS): pg_dump as a normal role would silently see only the rows its
# RLS policies allow. Never use nexus_core / nexus_billing for backups.

: "${NEXUS_PG_USER:=${PGUSER:-postgres}}"
: "${NEXUS_PG_DB:=nexuscore}"

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; }
die() { log "ERROR: $*"; exit 1; }

# pg <tool> [args...]  — run a Postgres client tool locally or inside NEXUS_PG_CONTAINER.
pg() {
  if [ -n "${NEXUS_PG_CONTAINER:-}" ]; then
    docker exec -i "$NEXUS_PG_CONTAINER" "$@"
  else
    "$@"
  fi
}

# psql_q <db> <sql>  — tuples-only, unaligned, one value per line.
psql_q() {
  # </dev/null: `docker exec -i` would otherwise swallow the stdin of an enclosing `while read` loop
  pg psql -X -v ON_ERROR_STOP=1 -U "$NEXUS_PG_USER" -d "$1" -At -c "$2" < /dev/null
}

# Count of RLS policies / tables with FORCE ROW LEVEL SECURITY in schemas core + billing (stored in the manifest).
rls_policy_count() { psql_q "$1" "SELECT count(*) FROM pg_policies WHERE schemaname IN ('core','billing')"; }
rls_forced_count() {
  psql_q "$1" "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname IN ('core','billing') AND c.relkind = 'r' AND c.relforcerowsecurity"
}

# rowcounts <db>  — "schema.table<TAB>count" for every ordinary table in core + billing (exact count(*), superuser => RLS bypassed).
rowcounts() {
  psql_q "$1" "SELECT format('SELECT %L || E''\t'' || count(*) FROM %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname)
               FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
               WHERE n.nspname IN ('core','billing') AND c.relkind = 'r' ORDER BY 1" |
    while IFS= read -r q; do psql_q "$1" "$q"; done
}

# migrations_applied <db> <schema>  — finished Prisma migrations ("0" when the schema has no _prisma_migrations yet).
migrations_applied() {
  if [ "$(psql_q "$1" "SELECT to_regclass('$2._prisma_migrations') IS NOT NULL")" = t ]; then
    psql_q "$1" "SELECT count(*) FROM $2._prisma_migrations WHERE finished_at IS NOT NULL"
  else
    echo 0
  fi
}
