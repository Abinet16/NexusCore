# NexusCore — Deployment & Secrets Guide

Status: **P12-1 (2026-12-22)** · Owner: QA, Security & DevOps · Related: [ARCHITECTURE §13–14](./ARCHITECTURE.md), [SECURITY §3.10a](./SECURITY.md), [SECURITY-REVIEW-P11](./SECURITY-REVIEW-P11.md), [MULTI-TENANCY §8](./MULTI-TENANCY.md), [DATABASE §9](./DATABASE.md)

This guide accompanies two **reference** deployments. They are starting points that were validated as described in
[§9](#9-what-was-verified-and-what-was-not), not turnkey platforms.

| Artifact | Path |
|---|---|
| Production Compose (standalone) | `infra/compose/docker-compose.prod.yml`, non-secret settings `infra/compose/prod.env.example` |
| Edge proxy (Caddy) | `infra/compose/caddy/Caddyfile` |
| Secret generator | `scripts/generate-prod-secrets.mjs` |
| Kubernetes (kustomize, no Helm) | `infra/k8s/base` (apps, ingress, NetworkPolicies, HPA), `infra/k8s/jobs` (migrations), `infra/k8s/examples/secrets.example.yaml` |
| Backup/restore runbook, restore drill, monitoring stack and alert runbook (P12-2) | [`OPERATIONS.md`](./OPERATIONS.md): `scripts/backup/**`, `infra/monitoring/**`, Compose profiles `backup` (prod file) and `monitoring` (dev file) |
| CI validation | `.github/workflows/ci.yml` job `deploy-config` |

## 1. Topology and edge rules

```
Internet ─443─> proxy (Caddy, TLS) ─┬─> web :3000                    (everything not listed below)
                                    ├─> core-api :4000               /api/auth/**, /api/v1/** (default)
                                    └─> billing-service :4300        /api/v1/orgs/:id/billing[/**], /api/v1/public/plans[/**],
                                                                     /api/v1/admin/billing[/**], /api/v1/webhooks[/**]
internal network only: core-api :4100 <-> billing-service :4200 <- worker :4400(health); postgres; redis
/internal/**  -> never routed (Caddy answers 404; internal listeners are not on the edge network)
```

* The route table mirrors `apps/web/src/lib/edge-routes.ts` (`EDGE_ROUTES`). **When a route changes, change both**
  (Caddyfile for Compose; Kubernetes keeps the single source of truth in web and only sends webhooks to billing-service).
* Only the proxy publishes ports (80, 443/tcp+udp). Postgres, Redis, the internal listeners and the worker health port are
  never published. The internal listeners bind to the `<svc>.internal` network alias (Compose) / are restricted by
  NetworkPolicy (Kubernetes).
* Compose uses a **standalone** file rather than an override of `docker-compose.yml`: an override can only add to the
  dev file's published ports, `env_file`s (Swagger on, Mailpit SMTP) and `.env.local` mounts, and a list cannot be un-set
  without `!reset`, so dev defaults would leak into production by omission. The prod file has its own project name
  (`nexuscore-prod`) so it never collides with a dev stack.
* Direct routing in Caddy (instead of "everything through the web rewrites") saves an API hop and keeps `/api/health/*`
  probes alive if web is down. The paths that reach each service are identical either way.

## 2. Configuration inventory

Generated from the Zod schemas: `packages/service-kit/src/config/config.ts` (`baseServiceEnv`),
`apps/core-api/src/config/core-api.config.ts`, `apps/billing-service/src/config/*.ts`, `apps/worker/src/config/worker.config.ts`.
**S** = secret (never in git, images, or env blocks; goes into the per-service secret file / secret manager).
`req` = required. Services refuse to boot on invalid or missing values.

Services read `<cwd>/.env.local` then `.env` but **real environment variables win**. The reference deployments therefore put
non-secret values in the environment (ConfigMap / `environment:`) and all secrets in one dotenv file mounted at `/app/.env.local`.

### 2.1 All HTTP services and the worker (shared)

| Variable | Notes |
|---|---|
| `NODE_ENV` | `production` (also forces secure cookies and forbids the fake payment provider) |
| `SERVICE_NAME` | fixed per service |
| `HOST` (0.0.0.0), `PORT`, `INTERNAL_HOST`, `INTERNAL_PORT` | public/internal listeners (core 4000/4100, billing 4300/4200). `INTERNAL_HOST` binds the internal listener to one address |
| `APP_URL` req | public https origin, exactly the browser origin (Origin check on mutations, Better Auth `trustedOrigins`, links in e-mails) |
| `REDIS_URL` req **S** | contains the password when Redis uses `requirepass`/ACL; `rediss://` for TLS |
| `SERVICE_PRIVATE_KEY` req **S** | this service's Ed25519 PKCS#8 PEM (escaped `\n`) |
| `SERVICE_KEY_ID` | optional; default is derived from the public key |
| `SERVICE_TRUSTED_KEYS` | `{ caller: { kid: SPKI PEM } }` of the services allowed to call this one (public keys; protect integrity, not secrecy) |
| `INTERNAL_TLS_ENABLED` | keep `false`; `true` is rejected at boot (mTLS is not implemented in the app, see [§8](#8-internal-mtls-staging-plan)) |
| `LOG_LEVEL`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `SWAGGER_ENABLED` | Swagger defaults to off in production; keep it off |

### 2.2 core-api

| Variable | Notes |
|---|---|
| `CORE_DATABASE_URL` req **S** | runtime role `nexus_core`, `?schema=core` |
| `BILLING_INTERNAL_URL` req | `http://billing-service.internal:4200` |
| `BETTER_AUTH_SECRET` req **S** | >= 32 chars. Signs/encrypts auth state **and encrypts 2FA secrets and backup codes at rest**. Read [§4.2](#42-better_auth_secret-and-2fa) before ever changing it |
| `BETTER_AUTH_URL` | default `APP_URL` |
| `AUTH_SECURE_COOKIES` | forced on in production |
| `AUTH_TRUSTED_PROXIES` | **set it** (R-2): CIDRs of the hops in front of core-api. Compose: the `edge` subnet (`NEXUS_EDGE_SUBNET`); Kubernetes: pod CIDR / ingress controller range in `config.yaml` |
| `AUTH_RATE_LIMIT_ENABLED` | default `true`, keep |
| `AUTH_BREACHED_PASSWORD_CHECK` (`on`/`off`), `AUTH_BREACHED_PASSWORD_TIMEOUT_MS` | default `on`; HIBP k-anonymity range API, fails open; needs egress to `api.pwnedpasswords.com:443` |
| `AUDIT_EXPORT_DIR` | volume shared with the worker |
| `MODULE_REGISTRY_SYNC_ENABLED`, `INVITATION_TTL_DAYS`, `INVITATION_PREVIEW_RATE_LIMIT`, `AUTH_SIGNIN_EMAIL_RATE_LIMIT` (10 per e-mail / 15 min, R-4) | defaults are fine |
| `SEED_PLATFORM_ADMIN_EMAIL`, `SEED_PLATFORM_ADMIN_PASSWORD` **S**, `SEED_PLATFORM_ADMIN_NAME` | only for the one-off admin CLI, never in the long-running service env |

### 2.3 billing-service

| Variable | Notes |
|---|---|
| `BILLING_DATABASE_URL` req **S** | runtime role `nexus_billing`, `?schema=billing` |
| `CORE_INTERNAL_URL` req | `http://core-api.internal:4100` |
| `STRIPE_SECRET_KEY` **S**, `STRIPE_WEBHOOK_SECRET` **S** | a provider is registered only when both are set |
| `CHAPA_SECRET_KEY` **S**, `CHAPA_WEBHOOK_SECRET` **S** | same rule |
| `ARIFPAY_API_KEY` **S**, `ARIFPAY_WEBHOOK_SECRET` **S**, `ARIFPAY_BENEFICIARY_ACCOUNT`, `ARIFPAY_BENEFICIARY_BANK` | webhook secret derives the notify token: >= 32 random chars |
| `INVOICE_PDF_DIR` | volume shared with the worker |
| `FEATURE_CATALOG_SYNC_ENABLED` | default `true` |
| `TRUSTED_PROXIES` | **set it** (R-2/R-3): same CIDRs as core-api's `AUTH_TRUSTED_PROXIES`. Without it every client behind the proxy shares one rate-limit bucket |
| `WEBHOOK_RATE_LIMIT`, `PUBLIC_PLANS_RATE_LIMIT` | requests per client IP and minute, defaults 600 / 60 (R-3). Webhooks fail open if Redis is down |
| `FAKE_PAYMENT_PROVIDER_ENABLED`, `FAKE_PROVIDER_WEBHOOK_SECRET` | **must be unset in production**: with `NODE_ENV=production` the flag aborts boot (R-5) |

Webhook endpoints to configure at the providers: `https://<domain>/api/v1/webhooks/{stripe,chapa,arifpay}`.

### 2.4 worker

Same provider variables as billing-service (identical values; the worker verifies and charges through the same registry), plus:
`CORE_DATABASE_URL` **S** and `BILLING_DATABASE_URL` **S** (both runtime roles), `CORE_INTERNAL_URL`, `BILLING_INTERNAL_URL`,
`HEALTH_PORT` (4400), `SMTP_URL` req **S** (`smtps://user:pass@host:465` / `smtp://user:pass@host:587`), `MAIL_FROM`, `APP_URL`,
`QUEUE_PREFIX`, `INVOICE_PDF_DIR`, `AUDIT_EXPORT_DIR`, and tuning knobs with safe defaults (`OUTBOX_*`, `EVENT_CONSUMER_CONCURRENCY`,
`NOTIFICATION_CONSUMER_CONCURRENCY`, `AUDIT_*` incl. `AUDIT_RETENTION_DAYS` (min 365, default 400), `BILLING_*_SCAN_INTERVAL_MS`,
`BILLING_RENEWAL_LEAD_HOURS`, `BILLING_RECONCILE_MIN_AGE_MINUTES`, `BILLING_SCAN_BATCH_SIZE`, `INVITATION_EXPIRY_SCAN_INTERVAL_MS`).

### 2.5 web

Build-time (Docker build args, baked into the image): `CORE_API_URL=http://core-api:4000`, `BILLING_API_URL=http://billing-service:4300`,
`NEXT_PUBLIC_APP_URL=https://<domain>`. **Changing the domain or service names requires rebuilding the web image.** Runtime: `NODE_ENV`, `HOSTNAME`, `PORT`. No secrets.

### 2.6 Migration jobs and infrastructure

| Component | Variables |
|---|---|
| migrate-core | `CORE_MIGRATOR_DATABASE_URL` **S** (role `nexus_migrator_core`), `CORE_DATABASE_URL` **S** (seed, runtime role) |
| migrate-billing | `BILLING_MIGRATOR_DATABASE_URL` **S**, `BILLING_DATABASE_URL` **S** |
| postgres (Compose) | `POSTGRES_PASSWORD_FILE`; role passwords consumed by `infra/postgres-init/01-schemas.sql`: `NEXUS_MIGRATOR_CORE_DB_PASSWORD`, `NEXUS_MIGRATOR_BILLING_DB_PASSWORD`, `NEXUS_CORE_DB_PASSWORD`, `NEXUS_BILLING_DB_PASSWORD` (all **S**) |
| proxy | `NEXUS_SITE_ADDRESS`, `NEXUS_ACME_EMAIL` |

Segregation (SECURITY §3.10a): provider keys only in billing-service and worker; `BETTER_AUTH_SECRET` only in core-api; every
service has its own Ed25519 key; web has no secrets and no database access.

## 3. Generating secrets

```bash
pnpm --filter @nexuscore/contracts build            # the generator reads the service names / scope matrix
SMTP_URL='smtps://user:pass@smtp.example.com:465' node scripts/generate-prod-secrets.mjs      # -> infra/compose/secrets/ (0700/0600, git-ignored)
```

| Secret | How |
|---|---|
| Service Ed25519 keys + `SERVICE_TRUSTED_KEYS` | `scripts/generate-prod-secrets.mjs` (same algorithm as `scripts/generate-service-keys.mjs`: `kid` = first 16 chars of base64url(SHA-256(SPKI DER)); trust map from `INTERNAL_SCOPE_MATRIX`). `generate-service-keys.mjs` is **dev only** (writes `apps/*/.env.local`) |
| `BETTER_AUTH_SECRET` | `openssl rand -base64 32` (the generator does this) |
| DB role passwords, Redis password | `openssl rand -hex 32` (hex keeps them URL-safe inside connection strings) |
| Stripe / Chapa webhook secrets | issued by the provider dashboards; ArifPay: `openssl rand -hex 32` |
| Provider API keys, SMTP credentials | from the providers; fill the commented placeholders in `billing-service.env` and `worker.env` (same values in both) |

Handling rules: files are created `0600`, never committed (`.gitignore` covers `secrets/`, `.env*`, `*.pem`, `*.key`, and gitleaks runs in CI), never baked into
images, never placed in `environment:`/ConfigMap values. In Compose they are mounted as Docker secrets
(`/run/secrets/*` or `/app/.env.local`); in Kubernetes as `Secret` volumes. For real production prefer a secret manager
(Vault, AWS/GCP Secret Manager + External Secrets Operator) that renders the same files/Secret objects, and managed Postgres/Redis (then drop those
two Compose services and run `infra/postgres-init/01-schemas.sql` once as superuser; it creates both schemas and the four roles and is idempotent).

Bootstrap of the first platform administrator (never through the public API, AUTHORIZATION §3.2) after the first deployment, with the credentials passed for this one command only:

```bash
docker compose -f infra/compose/docker-compose.prod.yml --env-file infra/compose/prod.env run --rm \
  -e SEED_PLATFORM_ADMIN_EMAIL=admin@example.com -e SEED_PLATFORM_ADMIN_PASSWORD='<long random>' \
  --entrypoint node core-api dist/cli/seed-platform-admin.js
```

The admin must then enroll 2FA (mandatory for platform roles; `/admin/*` answers `403 TWO_FACTOR_REQUIRED` until then). The command was executed once in P12-1 against the smoke-test stack (admin created).

## 4. Rotation

### 4.1 Service keys (zero-downtime, with overlap)

`SERVICE_TRUSTED_KEYS` holds `{ caller: { kid: publicKey } }`, so a callee can trust several keys of one caller at once. Rotating service **S**:

1. Generate a new Ed25519 pair for S (same openssl/node code as the generator). Compute its `kid`.
2. **Add** the new public key next to the old one in `SERVICE_TRUSTED_KEYS` of every callee of S (core-api <- billing-service, worker; billing-service <- core-api, worker; see `INTERNAL_SCOPE_MATRIX`). Roll those callees. Nothing changes yet.
3. Replace `SERVICE_PRIVATE_KEY` of S with the new key and roll S. New tokens carry the new `kid`; old tokens (<= 60 s lifetime) are still accepted until they expire.
4. After a full rollout plus a few minutes, **remove** the old `kid` from the callees and roll them again.
5. Emergency (suspected leak): skip the overlap, replace S's key and the callees' trust entries together and accept a brief window of 401s on internal calls (outbox relays and retries recover on their own); also treat the previous key as compromised for its remaining validity (tokens last 60 s, so the exposure ends quickly).

`generate-prod-secrets.mjs --force` regenerates **everything** (passwords too) and is for first installs only.

### 4.2 `BETTER_AUTH_SECRET` and 2FA

What it protects (core-api only): Better Auth's signing/encryption of its own state, **and the encryption at rest of every user's
TOTP secret and backup codes** (`twoFactor` plugin, `storeBackupCodes: 'encrypted'`, `apps/core-api/.../better-auth.adapter.ts`).

Consequences of simply replacing it with a new value:

* all sessions and in-flight auth cookies become invalid (everybody signs in again);
* **every enrolled TOTP secret and backup code becomes undecryptable.** Users with 2FA, including **all platform administrators** (2FA is mandatory for them) and
  members of organizations with `security.require_2fa`, can no longer complete a sign-in challenge. Recovery requires direct DB access: for each affected user
  delete the row in `core.two_factors` and set `core.users.two_factor_enabled = false`, then the user re-enrolls (an org owner / platform admin is
  prompted by the UI). Do this deliberately and audit it; do not do it as a "routine" rotation.

Therefore:

* **Never lose it.** Back it up with the same care as the database (a DB restore without the matching secret loses all 2FA enrollments). Store it in the secret manager with versioned history.
* **Never regenerate it on redeploy.** `scripts/generate-service-keys.mjs` deliberately never rotates it; neither does the prod generator unless you pass `--force` against an existing directory.
* **Planned rotation, supported by the library but not verified here.** Better Auth 1.7.x reads a versioned list `BETTER_AUTH_SECRETS="2:<new>,1:<old>"`
  (first entry encrypts new data, the rest decrypt old data, bare payloads written with the single `secret` stay readable through the legacy value). core-api does
  not pass `secrets` itself, but the library falls back to that environment variable while core-api still requires `BETTER_AUTH_SECRET` (keep it set to the
  **old** value as the legacy fallback). Rehearse this in staging first: enroll a test user with 2FA, rotate, then check that (a) the old session cookie, (b) the TOTP
  challenge and (c) a backup-code sign-in still work, and that a new enrollment is encrypted with the new version. Only then do it in production. If any check fails, roll back
  by restoring the old environment: nothing is re-encrypted in the database until a secret is actually rewritten, so rollback is cheap only if you have not yet let users re-enroll.
* If the secret is **leaked** (not lost): the attacker can forge auth state and decrypt TOTP seeds. Rotate as above, force re-enrollment of 2FA for all users, and revoke sessions (`DELETE` from `core.sessions`).

### 4.3 Database role passwords

Runtime role (`nexus_core`, `nexus_billing`) with minimal downtime:

1. `ALTER ROLE nexus_core PASSWORD '<new>'` as superuser (existing connections stay valid; new ones need the new password). Prisma pools reconnect lazily, so first update the secret, then roll.
2. Update `core-api.env`, `worker.env`, `migrate-core.env` (and `billing-service.env`, `worker.env`, `migrate-billing.env` for `nexus_billing`) and roll the services.
3. Migrator roles (`nexus_migrator_*`) are only used by the jobs: `ALTER ROLE` + update the `migrate-*.env` secret; no restart needed.
4. Superuser password: `POSTGRES_PASSWORD_FILE` is read only at first initialisation of the data directory; change it with `ALTER USER postgres PASSWORD ...` and update the secret afterwards.

Re-running `infra/postgres-init/01-schemas.sql` as superuser (with the four `NEXUS_*_DB_PASSWORD` variables set) is the idempotent way to re-apply grants and passwords together.
Redis: set the new `requirepass`, update `REDIS_URL` in the three service secrets, roll everything (BullMQ clients reconnect).

### 4.4 Provider and webhook secrets

Rotate at the provider (most support two active webhook secrets for an overlap window), update `billing-service.env` and `worker.env` identically, roll both. ArifPay: the webhook secret derives the token inside the `notifyUrl` of **new** checkouts, so in-flight sessions created before the rotation will fail token verification: rotate outside business hours and let reconciliation (`payment.reconcile-scan`) settle them.

## 5. Production must-have checklist

- [ ] `FAKE_PAYMENT_PROVIDER_ENABLED` and `FAKE_PROVIDER_WEBHOOK_SECRET` are **unset** (the service refuses to boot with the flag and `NODE_ENV=production`; CI also greps the rendered prod Compose).
- [ ] `NODE_ENV=production`, `SWAGGER_ENABLED=false`, `INTERNAL_TLS_ENABLED=false`.
- [ ] `AUTH_TRUSTED_PROXIES` (core-api) and `TRUSTED_PROXIES` (billing-service) = the proxy/web/ingress CIDRs (R-2) **and** the edge overwrites `X-Forwarded-For` (Caddy: `header_up X-Forwarded-For {remote_host}`; ingress-nginx: default). Behind an additional CDN/LB, list its CIDRs in Caddy `servers { trusted_proxies ... }` and drop the `header_up` lines.
- [ ] TLS everywhere on the public side: `APP_URL`/`NEXT_PUBLIC_APP_URL` are `https://` and equal the browser origin; secure (`__Secure-`) cookies are forced in production; HSTS is sent by Caddy and by web.
- [ ] Real SMTP in `worker.env` (`SMTP_URL`) and a deliverable `MAIL_FROM` (SPF/DKIM/DMARC for that domain). Without it verification, reset and invitation mails are never delivered.
- [ ] Payment provider keys **and** webhook secrets set per provider you enable, identical in billing-service and worker; webhook URLs registered at the providers.
- [ ] Persistent volumes for `INVOICE_PDF_DIR` (`/data/invoices`) and `AUDIT_EXPORT_DIR` (`/data/audit-exports`), writable by uid 1000, included in backups (Compose: named volumes `invoices`, `audit-exports` + the `volume-init` job; Kubernetes: ReadWriteMany PVCs). Multiple replicas need shared RWX storage (or S3 once implemented).
- [ ] Egress to `api.pwnedpasswords.com:443` for the breached-password check (it fails open, so blocking it silently disables it) and to the payment providers / SMTP; block everything else at the firewall.
- [ ] Postgres: backups with PITR (runbook and drill: [OPERATIONS §2-§5](./OPERATIONS.md)), TLS to the database if it is off-host, and `nexus_*` runtime roles non-superuser, non-owner (RLS depends on it); Redis with AOF + password.
- [ ] Platform administrator created via the CLI and 2FA enrolled; `BETTER_AUTH_SECRET` backed up (§4.2).
- [ ] Images pinned by tag/digest from your registry (CI builds and Trivy-scans them), `NEXUS_IMAGE_TAG` is never `local`; `caddy` image pinned.
- [ ] Log shipping and rotation (Compose: `json-file` 10 MB x 5 per container; Kubernetes: node-level), alerts on `/api/health/*`; backups, restore drill, monitoring and alerts: [OPERATIONS.md](./OPERATIONS.md).
- [ ] Open recommendations still apply: webhook/public rate limits at the edge (R-3), per-email sign-in throttle (R-4), see `SECURITY-REVIEW-P11.md`.

## 6. Running it

### 6.1 Compose

```bash
node scripts/generate-prod-secrets.mjs && $EDITOR infra/compose/secrets/worker.env      # SMTP + provider keys
cp infra/compose/prod.env.example infra/compose/prod.env && $EDITOR infra/compose/prod.env  # domain, image tag, edge subnet
docker compose -f infra/compose/docker-compose.prod.yml --env-file infra/compose/prod.env up -d --build --wait
```

Start order is enforced by `depends_on`: `postgres`/`redis` healthy -> `migrate-core`, `migrate-billing` and `volume-init` completed successfully ->
`core-api`, `billing-service`, `worker` healthy -> `web` -> `proxy`. A failed migration therefore keeps every app down (re-run `up` after fixing it; compose re-runs the one-shot jobs).
Hardening kept from the dev file on every app container: `read_only`, `tmpfs /tmp`, `cap_drop: ALL`, `no-new-privileges`, `init`, non-root user (image), plus memory/CPU/PID limits,
`restart: unless-stopped`, healthchecks (image `HEALTHCHECK`s for apps), `json-file` log rotation. Caddy runs as root only to bind 80/443 with `NET_BIND_SERVICE` as its single capability. Postgres keeps only the capabilities its entrypoint needs.
`internal` is an ordinary bridge network (apps need egress); constrain egress with host firewall rules.

### 6.2 Kubernetes

```bash
kubectl apply -f infra/k8s/base/namespace.yaml
# create the five Secrets (infra/k8s/examples/secrets.example.yaml), then:
kubectl apply -k infra/k8s/jobs
kubectl -n nexuscore wait --for=condition=complete job/migrate-core job/migrate-billing --timeout=600s
kubectl apply -k infra/k8s/base
```

Make an overlay (do not edit the placeholders in place) for: image names/tags (`images:`), host name and TLS issuer in `ingress.yaml`, `AUTH_TRUSTED_PROXIES` and `APP_URL`
in `config.yaml`, the managed Postgres/Redis CIDR (`10.100.0.0/16` placeholder) in `network-policies.yaml`, the ingress controller namespace label, `storageClassName` for the two RWX claims.
Included: Deployments with `runAsNonRoot`, `readOnlyRootFilesystem`, `drop: [ALL]`, `seccomp RuntimeDefault`, no service-account token, requests/limits, startup/readiness/liveness probes,
rolling updates with `maxUnavailable: 0`, PodDisruptionBudgets, an HPA for core-api (2-8 replicas at 70 % CPU), Pod Security Admission `restricted` on the namespace, default-deny NetworkPolicies with explicit allows
(internal ports 4100/4200 only from their ADR-0014 callers; the web pod reaches only 4000/4300; worker accepts no inbound), and an Ingress that sends only `/api/v1/webhooks` to billing-service and the rest to web (web applies the §1 rewrites).
Not included: Postgres/Redis (use managed services), cert-manager, the ingress controller, metrics-server for the HPA, a mesh.
The migration Jobs are immutable: delete them (or add a release suffix in the overlay) before the next release. Secrets mounted with `subPath` do not hot-reload: roll the Deployment after a change.

## 7. Migrations, order, rollback, zero downtime

* **Order.** Per release: (1) migrate-core and migrate-billing (independent schemas, may run in parallel), (2) then roll core-api, billing-service, worker, web. Apps never run DDL; they start only after the jobs completed.
* **Roles.** DDL runs as `nexus_migrator_core` / `nexus_migrator_billing` (own schema only). The **RLS migrations** (`..._row_level_security`) `ENABLE`/`FORCE` row level security and create policies, which only the **table owner** can do: they must run through the migrator role (the jobs do), never as the runtime role. Runtime roles are non-owners, which is what makes `FORCE ROW LEVEL SECURITY` bind them. If a migration was ever applied by another role, table ownership drifts and the RLS tests fail: fix ownership, do not widen privileges.
* **Seed.** After `migrate deploy` each job runs the idempotent seed as the runtime role (plans, features, permissions, system roles). Safe on every release.
* **Forward-only.** Prisma migrations have no down scripts here. Rollback stance: roll the **application** back to the previous image (migrations must therefore be backward compatible with the previous release: expand first, contract in a later release: add nullable columns/tables/indexes, never drop or rename in the same release that stops using them); roll the **database** back only by point-in-time recovery or a restore (runbook and drill: P12-2). Destructive changes need Architect approval (shared rules).
* **Zero downtime.** `maxUnavailable: 0` rolling updates behind readiness probes. During the overlap old and new pods run against the new schema, hence the expand/contract rule. Outbox relays use `FOR UPDATE SKIP LOCKED` and consumers are idempotent (inbox), so two worker versions can overlap; `jti` replay protection lives in Redis. A release that needs a non-additive migration is a planned maintenance window (scale web to zero or serve a maintenance page at the proxy, run the job, roll the apps).
* Compose has no rolling update: `docker compose up -d` recreates changed containers one by one (brief 502s from the proxy). For zero downtime use Kubernetes or run two Compose projects behind the proxy.

## 8. Internal mTLS (staging plan)

Not implemented in the applications by design (`INTERNAL_TLS_ENABLED=true` is rejected at boot); the compliant staging path is the **mesh/sidecar** option of
[SECURITY §3.10a](./SECURITY.md) and [ARCHITECTURE §14](./ARCHITECTURE.md): private CA (cert-manager) with certificates per service (SAN = the `*.internal` service name),
Linkerd/Istio/Envoy verifying mutual TLS in front of ports 4100/4200 while the apps keep serving plain HTTP on the pod network, the Ed25519 service token still mandatory, certificate lifetime < 30 days with automatic rotation, and the
two staging acceptance tests (no client certificate -> refused; valid token but certificate from another CA -> refused). In this reference, internal traffic is protected by network isolation (internal bridge network/NetworkPolicy) plus the signed service tokens only. **Status: planned, not done.**
The Kubernetes NetworkPolicies and the Compose `internal` network are the interim compensating controls.

## 9. What was verified and what was not

Verified in P12-1 (details and commands in [PROGRESS.md](./PROGRESS.md) Phase 12): `docker compose config` for the dev and prod files; the prod stack booted locally from freshly built images
with a `localhost` (Caddy internal CA) certificate, all containers healthy, every migration (incl. RLS, 2FA) and both seeds completed on an empty database through the migrator-role secret files, the platform-admin CLI created an admin; `/api/health/{core,billing}/{live,ready}` through TLS return 200, path routing to
core-api/billing-service/web confirmed from the services' own logs, `/internal/v1/ping` (also `/Internal/...` and `//internal/...`) answered 404 by the proxy and the internal listener is unreachable from the proxy container; `kubectl kustomize` and `kubeconform -strict` (Kubernetes 1.31) on both kustomizations; `actionlint` on the workflow.

Not verified: the Kubernetes manifests were never applied to a cluster (no server-side validation, no NetworkPolicy enforcement, HPA, ingress or PSA behaviour); Let's Encrypt issuance (the smoke test used Caddy's internal CA); the `BETTER_AUTH_SECRETS` rotation path (§4.2); secret rotation procedures were not rehearsed; real payment/SMTP traffic; multi-replica behaviour of the shared file volumes; resource limits are conservative starting values from the P11-3 load test headroom, not tuned.
