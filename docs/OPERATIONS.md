# NexusCore — Operations: Backup/Restore Runbook and Monitoring/Alerts

Status: **P12-2 (2026-12-22)** · Owner: QA, Security & DevOps · Related: [DEPLOYMENT](./DEPLOYMENT.md), [DATABASE](./DATABASE.md),
[ARCHITECTURE §9/§11](./ARCHITECTURE.md), [PERFORMANCE](./PERFORMANCE.md), [MULTI-TENANCY §8](./MULTI-TENANCY.md)

Part A (§1-§5) is the backup/restore runbook with the results of the restore drill that was actually executed. Part B (§6-§8) is the
monitoring stack (metrics, dashboards, alert rules) and a per-alert runbook.

| Artifact | Path |
|---|---|
| Backup / restore / verify / retention scripts (POSIX sh) | `scripts/backup/{backup,restore,verify,prune}.sh`, `lib.sh`, `test-prune.sh` |
| Optional `backup` Compose profile (production file) | `infra/compose/docker-compose.prod.yml` service `backup`, `scripts/backup/{backup-loop,healthcheck}.sh` |
| Metrics code | `packages/observability/src/metrics.ts`, `apps/worker/src/metrics/`, call sites listed in §6.2 |
| Collector (Prometheus exporter) | `infra/otel/collector.yaml` |
| Prometheus, rules, rule tests | `infra/monitoring/prometheus/{prometheus.yml,alerts.yml,alerts.test.yml}` |
| Grafana provisioning + dashboards | `infra/monitoring/grafana/**` |
| Compose `monitoring` profile | `infra/compose/docker-compose.yml` (prometheus, grafana; collector + jaeger) |
| CI validation | `.github/workflows/ci.yml` job `deploy-config` |

---

# Part A — Backup and restore

## 1. What must be backed up

| Data | Where | Loss means | Method |
|---|---|---|---|
| **PostgreSQL** `nexuscore` (schemas `core` + `billing`, 4 roles, RLS policies, grants) | `postgres-data` volume / managed DB | everything: tenants, users, subscriptions, invoices, audit log | `pg_dump -Fc` + `pg_dumpall --globals-only --no-role-passwords` (this doc); **PITR** for production (§3) |
| **Invoice PDFs** `/data/invoices`, **audit exports** `/data/audit-exports` | named volumes `invoices`, `audit-exports` | PDFs can be re-rendered from DB (invoice data is authoritative); audit exports are reproducible while the audit rows exist | `tar` of the volume (scripts: `NEXUS_BACKUP_PATHS`) or object-store versioning |
| **Secrets** (service Ed25519 keys, `BETTER_AUTH_SECRET`, DB/Redis passwords, provider keys + webhook secrets) | secret store / `infra/compose/secrets/` | the restored database cannot be used: without `BETTER_AUTH_SECRET` 2FA secrets cannot be decrypted ([DEPLOYMENT §4.2](./DEPLOYMENT.md)); without DB passwords roles cannot log in | **Not in these backups, by design.** Back up the secret store separately (offline, access-controlled). A backup without its secrets is not a recovery. |
| **Caddy** `caddy-data` (ACME account + certificates) | volume | certificates are re-issued (rate limits apply) | optional tar; low value |
| **Redis** | `redis-data` (AOF) | see below | AOF persistence + optional RDB snapshot |

### 1.1 Redis: what is lost and what needs persistence

Redis holds no system of record, but it is **not purely a cache**:

| Keys (`REDIS_KEYS`) | Nature | If lost |
|---|---|---|
| `authz:v1:*`, `authz:mods:v1:*`, `ent:v1:*`, `ent:lkg:*`, `bctx:*` | derived caches | rebuilt from the database / internal calls on demand; a cold start raises DB load and latency for a few minutes (the P11-3 hit ratio recovers from 0 to ~100 %). `ent:lkg` (24 h last-known-good snapshot for degraded mode) is gone until the next successful fetch |
| `authz:ver:*`, `ent:ver:*`, `user:ver:*`, `sess:revoked:*` | version counters / revocation markers, **derived from the DB and re-published on the next change** | restart core-api, billing-service and worker after a Redis loss. *Not verified:* behaviour of the version keys after a total Redis loss before the next RBAC/entitlement change (open item, §5) |
| `rl:*` | rate-limit counters | reset (briefly weaker throttling) |
| `usage:*` | hot usage meters, flushed to the DB every `BILLING_USAGE_FLUSH_INTERVAL_MS` | increments since the last flush are lost: usage under-counts by at most one flush interval |
| `bull:*` **BullMQ queues** | **durable work**: relayed outbox events waiting for a consumer, repeatable-job schedulers, delayed retries | events the relay already marked `DISPATCHED` but no consumer has processed are **lost** (the outbox no longer retries them). Schedulers are re-created when the worker starts |

**Recommendation (already the default in both Compose files and ARCHITECTURE §14):** `appendonly yes` (AOF, `everysec` = at most ~1 s of queue
state lost on a crash) with the data directory on a persistent volume; `--save ""` is fine because AOF is the persistence. A managed Redis must
have AOF or equivalent enabled. Redis needs **no** scheduled backup for correctness; `backup.sh` can take an RDB snapshot (`NEXUS_REDIS_*`) for
forensics and to shorten recovery, nothing more.

**Recovery of the lost-dispatch window** after a Redis loss or a restore of the database to a point in time: re-queue recently dispatched
events. Consumers dedupe through the inbox (`inbox_events`), so replaying is safe (at-least-once is the contract, ADR-0015). As a superuser, per
domain database schema (`core` and `billing` each have their own `outbox_events`), choose the window from the Redis loss time:

```sql
SET search_path = core;   -- and again with: billing
UPDATE outbox_events SET status = 'PENDING', dispatched_at = NULL, attempts = 0, available_at = now()
 WHERE status = 'DISPATCHED' AND dispatched_at > now() - interval '30 minutes';
```

## 2. Backup procedure

```sh
# dev stack example (from the repo root; superuser access via docker exec, no password needed on the local socket)
NEXUS_PG_CONTAINER=nexuscore-postgres-1 NEXUS_PG_USER=postgres \
NEXUS_REDIS_CONTAINER=nexuscore-redis-1 \
NEXUS_BACKUP_DIR=/var/backups/nexuscore \
NEXUS_BACKUP_PATHS="/path/to/invoices /path/to/audit-exports" \
scripts/backup/backup.sh
```

One timestamped directory per run (`20261222T115857Z/`): `nexuscore.dump` (`pg_dump -Fc`), `globals.sql`, optional `redis.rdb` and
`files-N.tgz`, `manifest.txt`, `SHA256SUMS`. Directory mode 0700, files 0600. A failed run removes its partial directory. Variables are documented
at the top of each script (`NEXUS_BACKUP_*`, `NEXUS_PG_*`, `PG*`).

What the dump preserves (and why each flag choice matters):

* **Both schemas and everything in them** — `pg_dump` of the whole database `nexuscore`: tables, data, indexes, sequences, `_prisma_migrations`
  (so `prisma migrate status` is "up to date" after a restore), the 23 RLS policies and the `ENABLE` + **`FORCE ROW LEVEL SECURITY`** flags,
  object ownership (migrator roles), `GRANT`s and `ALTER DEFAULT PRIVILEGES`. The scripts deliberately do **not** use `--no-owner` / `--no-acl`.
* **Roles** — `pg_dumpall --globals-only --no-role-passwords` writes the four `nexus_*` roles with their attributes
  (`NOSUPERUSER NOBYPASSRLS`, ...) and `ALTER ROLE ... SET search_path`. Passwords are not in the file; they come from the secret store when the
  roles are (re)created (`infra/postgres-init/01-schemas.sql`, re-applied by `restore.sh` with `NEXUS_RESTORE_REAPPLY_INIT=yes`).
* **The dump role must be a superuser** (or have `BYPASSRLS`): `nexus_core`/`nexus_billing` would silently dump only the rows their policies allow.
  `backup.sh` records exact per-table row counts (as a superuser, RLS bypassed) in the manifest for the later verification.

### 2.1 Scheduling

* **Host cron / systemd timer** (recommended where Postgres runs on a host or in Compose): e.g. `15 2 * * *  /opt/nexuscore/scripts/backup/backup.sh`
  with `NEXUS_BACKUP_RETENTION="7 4 12"` so retention runs after every successful backup. Alert on a missing/old newest directory.
* **Compose profile `backup`** (optional, production file): `docker compose -f infra/compose/docker-compose.prod.yml --env-file infra/compose/prod.env --profile backup up -d backup`.
  A pinned `postgres:16-alpine` container runs `backup-loop.sh` (every `NEXUS_BACKUP_INTERVAL_SECONDS`, default 86400; first run after 60 s)
  as the Postgres superuser with the root filesystem read-only, all capabilities dropped, the invoice/audit volumes mounted read-only and the
  result in the `backups` volume. Its healthcheck turns unhealthy when the newest backup is older than two intervals. It is a convenience for
  single-host Compose; with a managed database use the provider's snapshots + PITR instead. Tested: the hardened container (read-only,
  `--cap-drop ALL`, no-new-privileges) produced a verified backup and a passing healthcheck against a throwaway Postgres.
* Kubernetes: a `CronJob` running the same image and script is the equivalent (not provided in the reference manifests).

### 2.2 Encryption, offsite copy, retention

* **At rest:** keep the backup directory on encrypted storage (LUKS/dm-crypt, encrypted cloud volume, or an encrypted bucket) *and* encrypt the
  artifacts before they leave the host: `NEXUS_BACKUP_AGE_RECIPIENT=age1...` encrypts every file with [age](https://age-encryption.org) and
  deletes the plaintext (`restore.sh` decrypts with `NEXUS_AGE_IDENTITY=<private key file>`). The stock `postgres:16-alpine` image used by the
  `backup` profile has no `age`/`openssl`/`gpg`, so in that mode encrypt at the volume layer and with the offsite tool (restic, rclone `crypt`).
  Keep the private key **separately from the backups** (offline copy, password manager); a backup nobody can decrypt is no backup.
* **Offsite (3-2-1):** at least one copy in another failure domain/account. `NEXUS_BACKUP_UPLOAD_CMD` runs after a successful backup with the
  directory as `$1`, e.g. `rclone copy "$1" offsite:nexuscore-backups/$(basename "$1")`. Use a bucket with object lock/versioning and a
  write-only credential so a compromised host cannot delete history. The local copy is kept when the upload fails (and the run exits non-zero).
* **Retention:** `prune.sh <root> 7 4 12` keeps the newest backup of each of the last 7 days, 4 ISO weeks (Monday-based) and 12 months and
  deletes the rest; only directories named `YYYYMMDDTHHMMSSZ` are ever touched; `NEXUS_PRUNE_DRY_RUN=1` previews. `test-prune.sh` (also run in CI)
  checks 400 days of synthetic backups on a POSIX/busybox shell. Apply the same policy to the offsite copy (bucket lifecycle rules). Mind
  privacy regulations: backups contain personal data and the audit log; retention bounds how long deleted data survives.

## 3. Point-in-time recovery (guidance; not implemented in the reference)

A daily logical backup gives an RPO of up to 24 h, too coarse for billing data. For production:

* **Managed Postgres (preferred):** enable automated backups + PITR (RDS/Aurora, Cloud SQL, Azure, Neon, ...) with at least 7 days of WAL
  retention, cross-region copies of snapshots, and deletion protection. Restore = "restore to a new instance at timestamp T"; then run §4.4-§4.5.
* **Self-managed:** continuous WAL archiving with pgBackRest or WAL-G to object storage (`archive_mode=on`, `archive_command`, `wal_level=replica`),
  a weekly full + daily differential base backup, and recovery with `restore_command` + `recovery_target_time`. Keep `pg_dump` as a second,
  version-independent safety net (it also catches logical errors that WAL replay would faithfully reproduce, if you notice them late).
* PITR is cluster-wide: both schemas share one timeline, so billing and core stay consistent with each other (they live in one database).
* After any point-in-time restore, apply the outbox re-queue from §1.1 for the Redis side, and expect webhooks received after T to be
  re-delivered by the providers (idempotent by `(provider, event id)`).

## 4. Restore procedure

Always restore into a **new** instance first when investigating; replace production only after verification. Steps for a full restore:

1. **Provision** Postgres 16 (same or newer major) and Redis. In Compose/Kubernetes that is the normal stack with an empty `postgres-data`
   (the init script creates schemas and the four roles with the passwords from your secret store), but **do not start the apps yet**.
2. **Restore the database**

   ```sh
   NEXUS_RESTORE_CONFIRM=yes NEXUS_PG_CONTAINER=<postgres container> NEXUS_PG_USER=postgres \
   scripts/backup/restore.sh /var/backups/nexuscore/20261222T115857Z
   # bare instance that never ran infra/postgres-init/01-schemas.sql: add
   #   NEXUS_RESTORE_GLOBALS=yes  NEXUS_RESTORE_REAPPLY_INIT=yes  and export the four NEXUS_*_DB_PASSWORD variables
   ```

   The script verifies `SHA256SUMS`, optionally applies `globals.sql`, creates the database if missing and runs `pg_restore --clean --if-exists
   --single-transaction --exit-on-error` (all or nothing). Roles restored from `globals.sql` have **no password** until
   `NEXUS_RESTORE_REAPPLY_INIT=yes` runs `01-schemas.sql` (idempotent: passwords + grants). With a managed database run the same `pg_restore`
   with the provider's superuser-equivalent role and `psql -f 01-schemas.sql` for the passwords.
3. **Restore files:** `tar -xzf files-N.tgz` into the volume (`files.map` lists the original paths), owner uid/gid 1000.
4. **Redis (optional):** nothing is required for correctness (§1.1). To restore queue state, stop Redis, place `redis.rdb` as `dump.rdb` in its data
   directory (AOF disabled for that first start, or let Redis rewrite the AOF from the RDB), start it, then re-enable AOF. Then apply the
   re-queue SQL from §1.1 if the Redis snapshot is older than the database.
5. **Verify** before opening traffic:

   ```sh
   NEXUS_PG_CONTAINER=<postgres container> NEXUS_PG_USER=postgres scripts/backup/verify.sh /var/backups/nexuscore/20261222T115857Z
   ( cd packages/db-core    && CORE_MIGRATOR_DATABASE_URL=... CORE_DATABASE_URL=... pnpm db:migrate:status )   # "Database schema is up to date!"
   ( cd packages/db-billing && BILLING_MIGRATOR_DATABASE_URL=... BILLING_DATABASE_URL=... pnpm db:migrate:status )
   ```

   `verify.sh` checks against the backup manifest: RLS policy count, FORCE-RLS table count, no RLS-enabled table without FORCE, applied migration
   counts, the four roles (login, not superuser, `NOBYPASSRLS`), runtime-role grants (SELECT everywhere, no TRUNCATE, no cross-schema access) and
   the **exact row count of every table**. Add the application-level smoke test (§4.6).
6. **Start** migrate jobs (no-ops when up to date), core-api, billing-service, worker, web; restart apps after any Redis loss; check
   `/health/ready`, dashboards and that the outbox backlog drains.

### 4.1 Runtime-role smoke test (RLS) — run it after every restore

As the runtime role `nexus_core` (TCP, password from the secret store), with an organization id `$ORG` that has members:

```sql
SELECT count(*) FROM core.memberships;                                  -- 0   (no org context: fail closed)
BEGIN; SELECT set_config('app.current_organization_id', '<ORG>', true);
       SELECT count(*) FROM core.memberships;                           -- = the org's members (here 12)
       SELECT count(*) FROM core.memberships WHERE organization_id <> '<ORG>';   -- 0
COMMIT;
INSERT INTO core.memberships(id, organization_id, user_id) VALUES (gen_random_uuid(), '<ORG>', gen_random_uuid());
                                                                        -- ERROR: new row violates row-level security policy
SELECT count(*) FROM billing.invoices;      -- ERROR: permission denied for schema billing
CREATE TABLE core.x(i int);                 -- ERROR: permission denied for schema core
TRUNCATE core.memberships;                  -- ERROR: permission denied for table memberships
```

## 5. Restore drill (executed 2026-12-22)

**Setup:** macOS arm64, Docker Desktop, `postgres:16-alpine` (16.14), the repository's dev stack as the source (read-only use: `pg_dump` and a Redis
`--rdb` snapshot, no writes), throwaway containers for every target. Dev database: 89 MB, 57 tables (core 34 + billing 23), ~160 k rows
(`core.audit_logs` 44,612, `core.users` 7,195, `core.organizations` 3,395, `billing.outbox_events` 8,360, `billing.invoices` 141, `billing.payments` 87),
7 + 3 migrations, 23 RLS policies. Redis: 31,390 keys, 6,111 of them `bull:*`.

| Step | Result | Time |
|---|---|---|
| `backup.sh` (pg_dump, globals, Redis RDB, tar, manifest incl. exact counts of 57 tables, checksums) | OK; `nexuscore.dump` 9.7 MB, `redis.rdb` 11.7 MB; 21.9 MB total | 7-11 s end to end (pg_dump itself about 1 s) |
| Fresh `postgres:16-alpine` with the init script (roles + passwords + schemas) | ready | 5-9 s |
| `restore.sh` into the fresh instance (single transaction) | OK | **2-3 s** |
| `verify.sh` | **VERIFY OK**: 23 policies; 23 FORCE tables, 0 RLS tables without FORCE; migrations 7/3; the 4 roles `login, not superuser, NOBYPASSRLS`; `nexus_core` has SELECT on every core table and no TRUNCATE; `nexus_billing` has no USAGE on `core`; **row counts identical on all 57 tables** | 5 s |
| `prisma migrate status` against the restored DB as the migrator roles (core and billing) | "Database schema is up to date!" for both | ~2 s each |
| Runtime-role smoke (§4.1) as `nexus_core` | no context -> 0 rows; with the org context -> 12 rows (equal to the superuser's count for that org), 0 foreign rows; INSERT without context -> RLS violation; billing schema, DDL, TRUNCATE -> permission denied; `nexus_billing` on `billing.invoices` without context -> 0 rows | instant |
| **Variant B**: bare instance that never ran the init script, `NEXUS_RESTORE_GLOBALS=yes NEXUS_RESTORE_REAPPLY_INIT=yes` | roles created from `globals.sql` (attributes and `search_path` preserved), passwords + grants re-applied, verify OK, login as `nexus_core` works | 3 s restore |
| **Negative test**: delete 2 users in the restored copy, run `verify.sh` | FAILED with the three affected tables named (`users`, `accounts`, `sessions`), exit code 1 | - |
| **Redis**: RDB loaded into a throwaway `redis:7-alpine` | `DBSIZE` 31,390 = source, 6,111 `bull:*` keys = source | 2 s |
| **Applications on the restored DB** (monitoring test, §6.5): core-api, billing-service and worker started against the restored database and a fresh Redis | all three `/health/ready` 200; worker registered its schedulers; sign-in, org creation and member listing worked | - |
| Cleanup | all throwaway containers, volumes, the backup directory and the temp files removed; the dev, bunnabiz, farmos and other containers were not touched | - |

**RTO/RPO reading:** for this dataset a full logical restore plus verification is about 10 s of tool time; the real RTO is dominated by provisioning,
secret retrieval, image pulls and decisions, and grows roughly linearly with database size (pg_restore of large tables and index builds: measure on
production-sized data before promising an RTO). RPO of the logical backup = the backup interval; use PITR (§3) for minutes.

**Defects found and fixed by the drill:** (1) `docker exec -i` inside a `while read` loop swallowed the loop's stdin, so only one table's row count was
written to the manifest (caught because the manifest had 10 instead of 66 lines); (2) a manifest query on a database without migrations aborted the
group (`migrations_applied` helper now handles missing `_prisma_migrations`).

**Open items:** `pg_dumpall` 16.14 emits the psql meta-command `\restrict` in `globals.sql`; restore it with a `psql` of the same or a newer
patch level. Restore time and verification of a production-sized database, a cross-version restore (e.g. 16 -> 17) and an encrypted-backup
(`age`) restore were not exercised. The Redis behaviour after a total loss noted in §1.1 is untested. **Run the drill again** after each major
schema change and at least quarterly; record date, dataset size, timings, and the result here.

---

# Part B — Monitoring and alerts

## 6. Metrics

### 6.1 Pipeline

```
core-api / billing-service / worker ──OTLP/HTTP (15 s, /v1/metrics)──> otel-collector ──> prometheus exporter :8889 ──scrape──> Prometheus ──> Grafana
                                    └─ same endpoint, /v1/traces ───────────────────────> Jaeger
```

* One mechanism for traces and metrics: `OTEL_EXPORTER_OTLP_ENDPOINT` (empty = both off; `NODE_ENV=test` or `OTEL_SDK_DISABLED=true` = off). There is
  **no `/metrics` HTTP server in the apps**. The collector exposes Prometheus format on `:8889` (internal network only, never published);
  `resource_to_telemetry_conversion` turns `service.name` into the label `service_name` (`nexuscore-core-api`, `nexuscore-billing-service`,
  `nexuscore-worker`); `metric_expiration: 2m` makes a stopped service disappear (the `ServiceNotReporting` alert relies on it).
* Overhead: instruments are created lazily once; the HTTP middleware costs one `hrtime` pair and one histogram record per request; gauges are
  read only at export time (every 15 s: one small SQL aggregate per outbox domain on the indexed `outbox_events` table and one Redis `getJobCounts` per queue (6) in the worker),
  never on a request or job path. Disabled telemetry makes every call a no-op.
* The OTel `http`/`undici` instrumentations also emit their own standard metrics (`http_server_request_duration_seconds`,
  `http_client_request_duration_seconds`, ...) once a MeterProvider exists; the `nexuscore_*` series below are the ones dashboards and alerts use.

### 6.2 Metric catalog (Prometheus names)

| Metric | Type / labels | Source |
|---|---|---|
| `nexuscore_http_server_request_duration_seconds_{bucket,count,sum}` | histogram (s; buckets 5 ms ... 10 s with 0.3 s explicit); `http_request_method`, `http_route` (**route template**, `unmatched` when no route handled it), `status_class` (`2xx`...), `service_name` | `httpMetricsMiddleware` in `service-kit` `configureServiceApp` (core-api, billing-service) and in the worker's health listener |
| *error counts* | derived: `..._count{status_class="5xx"}` (also `4xx`) | same histogram |
| `nexuscore_process_uptime_seconds` | gauge | `registerProcessMetrics` (every service) |
| `nexuscore_outbox_pending`, `nexuscore_outbox_failed`, `nexuscore_outbox_oldest_pending_age_seconds` | gauge, `domain` (`core`/`billing`) | worker, `OutboxRelay.backlog()` |
| `nexuscore_queue_depth` | gauge, `queue`, `state` (`waiting`/`active`/`failed`; `delayed` is omitted because job schedulers always hold one) | worker, BullMQ `getJobCounts` |
| `nexuscore_queue_jobs_total` | counter, `queue`, `job_name` (scheduled-job name, `-` for event jobs), `outcome` (`completed`/`failed`; per attempt) | worker `QueueWorkersService` |
| `nexuscore_queue_job_item_failures_total` | counter, `queue`, `job_name` | scheduled scans that return `{ failed: n }` (renewal, collection, reconcile) |
| `nexuscore_authz_cache_lookups_total` | counter, `cache` (`set`/`catalog`), `result` (`hit`/`miss`/`error`) | `PermissionSetCache` (the P11-3 in-process counters are unchanged; `/internal/v1/stats/authz-cache` still works) |
| `nexuscore_billing_webhook_events_total` | counter, `provider`, `outcome` (`rejected` = invalid signature, `duplicate`, `processed`, `ignored`, `failed`) | billing-service `WebhooksService` |

**Label policy:** only bounded values (route templates, status classes, queue/job names, provider keys); never ids, emails, org ids or raw paths.
**Never name a label `job` or `instance`:** the collector's Prometheus exporter adds those itself (`job` = service name) and silently drops any
metric with a duplicate label. (Found by the end-to-end test: the first version used `job` and `nexuscore_queue_jobs_total` never appeared; it
is now `job_name`.)

### 6.3 Running the stack

```sh
docker compose --profile monitoring up -d              # jaeger + otel-collector + prometheus + grafana (pinned: prom/prometheus v3.5.0, grafana 12.1.0)
# apps on the host:   OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318   (the apps' .env.example default)
# apps in containers: NEXUS_CONTAINER_OTLP_ENDPOINT=http://otel-collector:4318
```

Prometheus http://127.0.0.1:9090 (`/alerts`, `/rules`), Grafana http://127.0.0.1:3001 (admin / `NEXUS_GRAFANA_ADMIN_PASSWORD`, default `admin`
for local use only; bound to 127.0.0.1), Jaeger http://127.0.0.1:16686. If a dev collector is already running it keeps its old config: recreate it
(`docker compose --profile monitoring up -d --force-recreate otel-collector`) to start exposing metrics.

Dashboards (provisioned, folder *NexusCore*): **Service RED** (rate, 5xx ratio, p50/p95/p99, status classes, p95 and 5xx by route, readiness,
uptime; `service` variable), **Outbox & queues** (oldest age, pending, FAILED, queue depth, job outcomes, scan completions and item failures),
**Authz cache & billing** (hit ratios, lookups by result, webhook outcomes, failures, rejected signatures, duplicates).

**Production:** the same files apply. Run the collector next to the apps, point `NEXUS_OTLP_ENDPOINT` at it, and either run Prometheus +
Alertmanager yourself (add `alerting.alertmanagers` to `prometheus.yml`, route `severity=critical` to paging, `warning` to chat/e-mail) or
replace the Prometheus exporter with a `prometheusremotewrite`/vendor exporter in `collector.yaml` and load `alerts.yml` into the managed
ruler. The prod Compose file deliberately has no monitoring services (use managed or a separate stack); secure Grafana (SSO, no default password).

### 6.4 Validation performed

`promtool check rules` (17 rules, SUCCESS), `promtool check config`, `promtool test rules alerts.test.yml` (4 scenario groups covering
7 alerts: 5xx ratio, p95, outbox age, readiness, webhook failures, service not reporting, renewal item failures: SUCCESS), collector `validate`, the three dashboards
parse as JSON and were provisioned by Grafana (3 dashboards in folder NexusCore, datasource uid `nexuscore-prometheus`, a query through Grafana's
`/api/ds/query` returned data). Docker images used: `prom/prometheus:v3.5.0`, `otel/opentelemetry-collector-contrib:0.120.0`, `grafana/grafana:12.1.0`.
All of it runs in CI (`deploy-config`). Unit tests: `packages/observability` (`metrics.test.ts`) and `apps/worker` (`worker-metrics.test.ts`).

### 6.5 End-to-end check (2026-12-22)

Separate Compose project (`nexus-mon-test`, alternate ports) with collector, Prometheus, Grafana and Jaeger, plus core-api, billing-service
and worker started from `dist` against the **restored** throwaway database and a fresh Redis. After generating traffic (health probes, a 404 scan, an
unauthenticated 4xx, public plans, a signed-in member listing, three unsigned Stripe webhook posts with the fake provider enabled), Prometheus
returned `nexuscore_http_server_request_duration_seconds` per service/route/status class (route templates such as
`/api/v1/orgs/:orgId/members`, `unmatched` for the scanner paths), `nexuscore_outbox_*` (domains `core`, `billing`),
`nexuscore_queue_depth` for all 6 queues, `nexuscore_queue_jobs_total` (relay, `audit.export-scan`, `usage.flush-counters`, event consumers),
`nexuscore_authz_cache_lookups_total` (set: 5 hits / 1 miss, catalog: 5 / 1), `nexuscore_billing_webhook_events_total{provider="stripe",outcome="rejected"} 3`,
17/17 rules loaded healthy, no alert firing. Everything started was stopped and removed afterwards.

## 7. Alert runbook

Rule source: `infra/monitoring/prometheus/alerts.yml` (thresholds are starting values; tune with real traffic). Severity `critical` = page,
`warning` = ticket/chat. Commands assume Compose (`docker compose -f infra/compose/docker-compose.prod.yml logs --tail=200 <service>`); on
Kubernetes use `kubectl -n nexuscore logs deploy/<service>`. Every log line carries `requestId`/`traceId`: take it to Jaeger.

### ServiceNotReporting (critical; core-api, billing-service, worker)
*Meaning:* no uptime sample for 5 min: the process is down/crash-looping, or its OTLP export or the collector is broken (then every service alerts).
*First actions:* `docker compose ps` / `kubectl get pods`; if only one service: its logs and `/health/live`; if all: collector container and its
logs (`otel-collector`), network to `:4318`, then Prometheus targets (http://prometheus:9090/targets). A down **worker** means no outbox relay, no
scheduled jobs (renewals, trial expiry, audit retention), no e-mail: restart it first, then watch the outbox backlog drain.

### ReadinessFailing (critical)
*Meaning:* `/health/ready` answers 503 on a service: its database schema or Redis check fails (billing reporting core down is only *degraded*, not 503).
*First actions:* `curl` the service's `/health/ready` (internal) and read `checks` (which dependency, error text); Postgres: `pg_isready`, connection
count, disk full; Redis: `redis-cli ping` / memory / AOF errors; check recent secret/password rotation ([DEPLOYMENT §4.3](./DEPLOYMENT.md)).

### High5xxRate (critical)
*Meaning:* more than 5 % of a service's requests fail with 5xx over 5 min (and non-trivial traffic).
*First actions:* Service RED dashboard -> "5xx by route" to find the route; service logs filtered to `level>=50`; check the last deploy
(rollback the application image, migrations are forward-compatible, [DEPLOYMENT §7](./DEPLOYMENT.md)); dependency health (DB, Redis, the other
service's internal API: circuit breaker logs); open a failing trace in Jaeger by `traceId`.

### HighLatencyP95 (warning)
*Meaning:* p95 above 300 ms (PRD target) for 10 min, health probes excluded. (P11-3 measured < 51 ms at 50 rps, so this is a regression signal.)
*First actions:* dashboard "p95 latency by route"; slow queries (`pg_stat_statements`, locks, `pg_stat_activity`), authz cache hit ratio
(a cold or erroring cache pushes every request to the DB), Redis latency, CPU/memory throttling against the Compose/k8s limits, noisy outbound
calls in traces (payment providers, SMTP, HIBP).

### OutboxBacklogAge (warning) / OutboxBacklogAgeCritical (critical)
*Meaning:* the oldest `PENDING` outbox row of `domain` is older than 5 min (30 min for critical). Cross-service effects (entitlement mirrors,
authz version publication, notifications) are delayed; rows in retry backoff count as pending.
*First actions:* is the worker up and is `outbox.<domain>` completing jobs (`nexuscore_queue_jobs_total`, worker logs `outbox event publish failed`)?
Redis reachable? Poison/large batch? Check `last_error`:
`SELECT type, attempts, last_error FROM outbox_events WHERE status='PENDING' ORDER BY created_at LIMIT 20;` (superuser, per schema).
Restarting the worker is safe (`FOR UPDATE SKIP LOCKED`, at-least-once + inbox dedupe).

### OutboxEventsFailed (warning)
*Meaning:* rows reached `FAILED` (relay gave up after `OUTBOX_MAX_ATTEMPTS` or a malformed envelope) and will not be retried automatically.
*First actions:* read `last_error` (`SELECT id, type, attempts, last_error FROM outbox_events WHERE status='FAILED'`); fix the cause (Redis, code, bad
payload); then re-queue: `UPDATE outbox_events SET status='PENDING', attempts=0, available_at=now() WHERE status='FAILED' AND id = ...`. Malformed rows
need a data fix or a deliberate decision to drop them (record it).

### QueueBacklog (warning)
*Meaning:* more than 100 jobs waiting on a queue for 10 min: consumers are slower than producers or stopped.
*First actions:* which queue (`events.core`, `events.billing`, `events.notifications`, `billing.lifecycle`, `tenancy`, `outbox.*`)? Worker alive and
not saturated (CPU, `EVENT_CONSUMER_CONCURRENCY`, `NOTIFICATION_CONSUMER_CONCURRENCY`)? A stuck consumer (SMTP timeout on `events.notifications`)? Scale
worker replicas (safe: BullMQ + `SKIP LOCKED`); a failing handler shows in `QueueJobFailures`.

### QueueJobFailures (warning)
*Meaning:* more than 5 failed job attempts on a queue in 10 min (attempts, not final failures: event jobs retry 5 times with backoff).
*First actions:* worker log `job failed` (queue, `jobName`, `err`); transient (SMTP, provider, DB blip) or deterministic (code/data: the same job id
fails every attempt)? Failed jobs are retained 7 days (24 h for notifications); a deterministic failure needs a fix and a re-queue of the event.

### WebhookFailureSpike (critical)
*Meaning:* at least 3 payment-webhook deliveries for `provider` failed processing in 10 min (the event is stored, with `attempts`/`last_error`; payments may not be applied).
*First actions:* `GET /api/v1/admin/billing/webhook-events?status=failed` (platform admin) for `lastError`; typical causes: provider API down during
`verifyPayment`, DB error, unknown payment reference. Fix the cause, then replay each event with `POST /api/v1/admin/billing/webhook-events/:id/retry`
(audited). Check provider dashboards for undelivered events (they retry for days).

### WebhookSignatureRejections (warning)
*Meaning:* more than 20 webhooks rejected for an invalid signature in 10 min.
*First actions:* a rotated or wrong webhook secret (compare `billing-service.env` and `worker.env` with the provider, [DEPLOYMENT §4.4](./DEPLOYMENT.md)) — real payments
would then be silently unconfirmed; otherwise probing: look at source IPs at the edge and consider rate limiting (R-3).

### RenewalJobFailing (critical)
*Meaning:* `subscription.renewal-scan`, `invoice.collect-scan` or `payment.reconcile-scan` reported per-item failures or failed as a whole in the last 30 min:
renewal invoices are not being created, charges not collected or payments not reconciled; lapses and wrongful suspensions follow.
*First actions:* worker logs `renewal failed` / `collection failed` (subscription or invoice id) and the error; provider connectivity/credentials; DB errors; the
failing item will be retried at the next scan, so fix the root cause rather than re-running; review affected subscriptions in the admin billing UI.

### RenewalScanStalled (critical)
*Meaning:* the worker has been up for 30+ minutes but no `subscription.renewal-scan` completed (default cadence 5 min, `BILLING_RENEWAL_SCAN_INTERVAL_MS`).
*First actions:* worker logs for `scheduled jobs registered`; is `billing.lifecycle` queue draining (`nexuscore_queue_depth`)? Redis scheduler keys lost
(restart the worker to re-register `upsertJobScheduler`)? A long-running job blocking the single-concurrency scheduled worker?
(Alert fires only when the series exists or the worker uptime is known; it is silent if the whole worker is down: that is `ServiceNotReporting`.)

### AuthzCacheHitRatioLow (warning)
*Meaning:* permission-set cache hit ratio below 50 % for 15 min (steady state ~100 %, ~80 % under heavy RBAC churn per P11-3). Every miss is a DB read.
*First actions:* heavy RBAC/membership churn (a bulk import bumps `authz_version` per org)? Redis eviction (`maxmemory`, `evicted_keys`) or restart? TTL
settings? Expect p95 to rise: see HighLatencyP95.

### AuthzCacheErrors (warning)
*Meaning:* Redis read errors in the authz cache. Authorization keeps working (falls back to the DB, never to allow) with more load and latency.
*First actions:* Redis health, memory, connection limits, network; correlate with ReadinessFailing.

## 8. Known gaps

* **Not instrumented:** Prisma/DB pool timings (traces only, via `@prisma/instrumentation`; Prisma metrics are a preview feature we did not enable),
  the Next.js `web` app, per-internal-endpoint client metrics and circuit-breaker state (ARCHITECTURE §11 lists them as target metrics), billing principal cache hit ratio,
  event-consumer lag/duration histograms and outbox relay throughput.
* No Alertmanager, no notification channels, no SLO/error-budget rules, no logs pipeline (Loki/ELK) in the reference. Thresholds are untuned
  (no production traffic); the p95 alert uses the whole service, not per route.
* The metrics stack was validated locally with the dev topology; the production Compose file and Kubernetes manifests do not deploy a collector/Prometheus/Grafana.
* Backup: restore of a production-sized database, `age`-encrypted artifacts, cross-version restore, Kubernetes `CronJob`, PITR (documented only),
  Redis total-loss behaviour of the version keys, and the offsite upload hook were not exercised. The `backup` Compose profile was tested standalone
  (hardened container against a throwaway Postgres), not inside a full prod stack boot.
