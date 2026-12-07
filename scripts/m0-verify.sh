#!/usr/bin/env bash
# =============================================================================
# M0 verification against a running full Compose stack (docs/DEVELOPMENT-ROADMAP.md §3).
#
#   pnpm keys:generate && docker compose up -d --build --wait && scripts/m0-verify.sh
#   COMPOSE_PROJECT_NAME=nexuscore-m0 NEXUS_WEB_PORT=3010 scripts/m0-verify.sh   # other project/ports
#
# Checks (each prints PASS/FAIL; exit code = number of failures):
#   1. migrate-core / migrate-billing exited 0 and both _prisma_migrations tables are complete
#   2. core-api, billing-service, worker, web report healthy (Docker healthchecks = /health/ready)
#   3. web reaches both services through its Next.js rewrites (/api/health/{core,billing}/ready)
#   4. signed internal ping both directions inside the `internal` network; unsigned → 401
#   5. an outbox event from each domain is relayed by the worker container and its job is completed
#      on the OTHER domain's queue (core → events.billing, billing → events.core)
#   6. from the `edge` network: public ports reachable; internal ports (4100/4200), Postgres, Redis and
#      the worker unreachable; internal ports not published to the host
# =============================================================================
set -uo pipefail

cd "$(dirname "$0")/.."
PROJECT="${COMPOSE_PROJECT_NAME:-nexuscore}"
WEB_PORT="${NEXUS_WEB_PORT:-3000}"
dc() { docker compose -p "$PROJECT" "$@"; }

failures=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() {
  printf 'FAIL  %s\n' "$*"
  failures=$((failures + 1))
}
check() { # check "<description>" <command...>
  local desc=$1
  shift
  local out
  if out=$("$@" 2>&1); then pass "$desc${out:+ — $out}"; else fail "$desc${out:+ — $out}"; fi
}

echo "== M0 verification (project: $PROJECT) =="

# 1. migrations ----------------------------------------------------------------
for job in migrate-core migrate-billing; do
  id=$(dc ps -a -q "$job")
  code=$(docker inspect -f '{{.State.ExitCode}} {{.State.Status}}' "$id" 2>/dev/null || echo 'missing')
  if [ "$code" = "0 exited" ]; then pass "$job exited 0"; else fail "$job state: $code"; fi
done
for schema in core billing; do
  check "$schema._prisma_migrations: all applied, none failed" dc exec -T postgres sh -c \
    "psql -U \"\$POSTGRES_USER\" -d nexuscore -tAc \"SELECT CASE WHEN count(*) > 0 AND count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL) = 0 THEN 'applied: ' || string_agg(migration_name, ',') ELSE NULL END FROM $schema._prisma_migrations\" | grep applied"
done

# 2. health --------------------------------------------------------------------
for svc in core-api billing-service worker web; do
  id=$(dc ps -q "$svc")
  health=$(docker inspect -f '{{.State.Health.Status}}' "$id" 2>/dev/null || echo 'missing')
  if [ "$health" = healthy ]; then pass "$svc healthy"; else fail "$svc health: $health"; fi
done

# 3. web → services through rewrites -------------------------------------------
for target in core billing; do
  check "web /api/health/$target/ready via rewrite → 200 ok" sh -c \
    "body=\$(curl -fsS --max-time 5 http://127.0.0.1:$WEB_PORT/api/health/$target/ready) && echo \"\$body\" | grep -q '\"status\":\"ok\"' && echo \"\$body\""
done

# 4. signed internal ping both directions (inside the internal network) --------
ping_js() { # $1 caller, $2 target, $3 env var with the target's internal URL
  cat <<JS
process.loadEnvFile('/app/.env.local');
const kit = require('@nexuscore/service-kit');
const signer = new kit.ServiceTokenSigner('$1', kit.parsePrivateKey(process.env.SERVICE_PRIVATE_KEY));
const baseUrl = process.env.$3;
(async () => {
  const unsigned = await fetch(baseUrl + '/internal/v1/ping');
  if (unsigned.status !== 401) throw new Error('unsigned call answered ' + unsigned.status);
  const data = await new kit.InternalHttpClient({ signer, target: '$2', baseUrl }).get('/ping');
  if (data.service !== '$2' || data.caller !== '$1') throw new Error(JSON.stringify(data));
  console.log(baseUrl + ' signed → ' + JSON.stringify(data) + '; unsigned → 401');
})().catch((e) => { console.error(e.message); process.exit(1); });
JS
}
check "core-api → billing-service signed internal ping" \
  dc exec -T core-api node -e "$(ping_js core-api billing-service BILLING_INTERNAL_URL)"
check "billing-service → core-api signed internal ping" \
  dc exec -T billing-service node -e "$(ping_js billing-service core-api CORE_INTERNAL_URL)"

# 5. outbox → worker → other domain's queue ------------------------------------
insert_event() { # $1 schema, $2 role password var, $3 role, $4 event type, $5 source
  dc exec -T postgres sh -c "PGPASSWORD=\"\$$2\" psql -h 127.0.0.1 -U $3 -d nexuscore -tAq -v ON_ERROR_STOP=1" <<SQL
WITH v AS (SELECT gen_random_uuid() AS id)
INSERT INTO $1.outbox_events (id, type, aggregate_type, aggregate_id, payload)
SELECT v.id, '$4', 'm0-probe', v.id,
       jsonb_build_object('id', v.id, 'type', '$4', 'version', 1, 'source', '$5', 'organizationId', NULL,
                          'occurredAt', to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                          'traceparent', NULL, 'actor', jsonb_build_object('type', 'system'),
                          'payload', jsonb_build_object('probe', 'm0-verify'))
FROM v RETURNING id;
SQL
}
verify_event() { # $1 schema, $2 pw var, $3 role, $4 type, $5 source, $6 consumer queue
  local id status finished
  id=$(insert_event "$1" "$2" "$3" "$4" "$5" | tr -d '[:space:]')
  [ -n "$id" ] || {
    fail "$1 outbox insert ($4)"
    return
  }
  for _ in $(seq 1 30); do
    status=$(dc exec -T postgres sh -c "PGPASSWORD=\"\$$2\" psql -h 127.0.0.1 -U $3 -d nexuscore -tAc \"SELECT status FROM $1.outbox_events WHERE id = '$id'\"" | tr -d '[:space:]')
    finished=$(dc exec -T redis redis-cli HGET "bull:$6:$id" finishedOn | tr -d '[:space:]')
    [ "$status" = DISPATCHED ] && [ -n "$finished" ] && break
    sleep 1
  done
  local completed
  completed=$(dc exec -T redis redis-cli ZSCORE "bull:$6:completed" "$id" | tr -d '[:space:]')
  if [ "$status" = DISPATCHED ] && [ -n "$finished" ] && [ -n "$completed" ]; then
    pass "$1.outbox_events $4 ($id) → DISPATCHED → job completed on $6"
  else
    fail "$1 event $id: status=$status finishedOn=$finished completed=$completed (queue $6)"
  fi
}
verify_event core NEXUS_CORE_DB_PASSWORD nexus_core organization.created core-api events.billing
verify_event billing NEXUS_BILLING_DB_PASSWORD nexus_billing audit.record_requested billing-service events.core

# 6. edge isolation --------------------------------------------------------------
edge_js=$(
  cat <<'JS'
const net = require('node:net');
const probe = (host, port) => new Promise((resolve) => {
  const s = net.connect({ host, port, timeout: 2000 });
  s.once('connect', () => { s.destroy(); resolve('open'); });
  s.once('timeout', () => { s.destroy(); resolve('timeout'); });
  s.once('error', (e) => resolve(e.code));
});
const expectations = [
  ['core-api', 4000, true], ['billing-service', 4300, true], ['web', 3000, true],
  ['core-api', 4100, false], ['billing-service', 4200, false],
  ['core-api.internal', 4100, false], ['billing-service.internal', 4200, false],
  ['postgres', 5432, false], ['redis', 6379, false], ['worker', 4400, false],
];
(async () => {
  let bad = 0;
  for (const [host, port, open] of expectations) {
    const r = await probe(host, port);
    const ok = open ? r === 'open' : r !== 'open';
    if (!ok) bad++;
    console.log(`${ok ? 'ok ' : 'BAD'} ${host}:${port} → ${r} (expected ${open ? 'open' : 'unreachable'})`);
  }
  process.exit(bad);
})();
JS
)
web_image=$(docker inspect -f '{{.Config.Image}}' "$(dc ps -q web)")
check "edge network probe (container on ${PROJECT}_edge)" \
  docker run --rm --network "${PROJECT}_edge" --user node "$web_image" node -e "$edge_js"
for pair in core-api:4100 billing-service:4200; do
  svc=${pair%%:*} port=${pair##*:}
  if dc port "$svc" "$port" >/dev/null 2>&1; then fail "$svc:$port is published to the host"; else pass "$svc:$port not published to the host"; fi
done

echo "== $failures failure(s) =="
exit "$failures"
