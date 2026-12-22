# NexusCore — System Architecture

Status: **Revision 2 — three-service architecture (user decision 2026-12-07)** · Owner: System Architect

Single source of truth for system structure. Details: [DATABASE](./DATABASE.md) · [ERD](./ERD.md) · [API-CONTRACTS](./API-CONTRACTS.md) · [MULTI-TENANCY](./MULTI-TENANCY.md) · [AUTHORIZATION](./AUTHORIZATION.md) · [BILLING](./BILLING.md) · [PLUGIN-ARCHITECTURE](./PLUGIN-ARCHITECTURE.md) · [SECURITY](./SECURITY.md) · [ADRs](./ADRs/)

---

## 1. Architectural style

* **Three backend services, no more** (ADR-0012, supersedes the modular monolith ADR-0001): `core-api`, `billing-service`, `worker`. The Next.js `web` app is the frontend.
* Each HTTP service is internally a **modular NestJS application** (layered modules, table ownership, boundary lint — the ADR-0001 rules apply *inside* a service).
* **Database ownership per service**: one PostgreSQL instance, schemas `core` and `billing`, separate Prisma 6 projects and DB roles, **no cross-schema FKs or queries** (ADR-0013).
* **Sync** inter-service calls: internal REST `/internal/v1/*` on private ports with signed short-lived service tokens, mTLS-ready (ADR-0014). **Async**: per-service transactional outbox → worker → BullMQ consumer queues, idempotent consumers with inbox tables (ADR-0015).
* **pnpm workspaces + Turborepo** (ADR-0002) · **Zod/TS contracts** in `@nexuscore/contracts` (ADR-0009) · **org in URL path** (ADR-0003) · **Better Auth in core-api only** (ADR-0004).

## 2. Services

| Service | Port (public / internal) | Responsibilities | DB schema (role) | Calls |
|---|---|---|---|---|
| **core-api** | 4000 / 4100 | Better Auth (`/api/auth/*`), users, organizations, memberships, invitations, roles, permissions, authorization engine, audit logs (incl. billing audit events), settings, notifications API, module registry & installations, plugin hosting (`/orgs/:orgId/m/:moduleKey/*`), org context bootstrap | `core` (`nexus_core`) | billing-service internal: entitlement snapshots, deletion eligibility |
| **billing-service** | 4300 / 4200 | plans/prices/features, subscriptions, entitlements, usage, payments + Stripe/Chapa/ArifPay adapters, invoices, payment webhooks, billing settings, billing admin | `billing` (`nexus_billing`) | core-api internal: principal/permission resolution, org summary, usage gauges, billing contacts |
| **worker** | – / 4400 (health only) | outbox relays (both schemas), event consumers, renewals, dunning, reconciliation, invoice PDFs, email & notification delivery, scans/cleanup | both (with each service's role, through that service's domain library) | providers (renewal charges, verify), SMTP, internal APIs where needed |
| **web** (frontend) | 3000 | Next.js App Router UI; same-origin proxy for `/api/*` | – | core-api, billing-service (via rewrites) |

## 3. System context

```mermaid
flowchart LR
  B[Browser] -->|HTTPS| LB[Ingress / LB<br/>TLS]
  LB -->|/ , /api/*| WEB[web<br/>Next.js]
  LB -->|/api/v1/webhooks/*| BILL
  WEB -->|"/api/auth/*, /api/v1/** (default)"| CORE[core-api<br/>NestJS :4000]
  WEB -->|"/api/v1/orgs/:orgId/billing/**<br/>/api/v1/public/plans<br/>/api/v1/admin/billing/**"| BILL[billing-service<br/>NestJS :4300]
  BILL -->|"internal :4100<br/>Service JWT"| CORE
  CORE -->|"internal :4200<br/>Service JWT"| BILL
  CORE --> PGc[(Postgres<br/>schema core)]
  BILL --> PGb[(Postgres<br/>schema billing)]
  CORE & BILL & WRK --> RD[(Redis<br/>cache · BullMQ · rate limits · version keys)]
  WRK[worker<br/>NestJS + BullMQ] --> PGc & PGb
  WRK --> SMTP[SMTP]
  BILL & WRK --> PROV[Stripe · Chapa · ArifPay]
  PROV -->|webhooks| LB
  B -.->|hosted checkout| PROV
  CORE & BILL & WRK & WEB -->|OTLP| OTEL[OTel Collector]
  CORE & BILL & WRK --> OBJ[(S3-compatible storage)]
```

## 4. Monorepo layout

```
nexuscore/
├─ apps/
│  ├─ web/              # Next.js App Router (org dashboard + platform admin)
│  ├─ core-api/         # NestJS: identity, tenancy, authz, audit, settings, notifications, modules, plugin host
│  │  └─ src/{main.ts, internal.main.ts?, modules/*, domain.ts (library export for worker)}
│  ├─ billing-service/  # NestJS: billing domain + provider adapters + webhooks
│  │  └─ src/{main.ts, modules/*, domain.ts}
│  └─ worker/           # NestJS standalone: relays, consumers, schedulers, processors
├─ packages/
│  ├─ contracts/        # @nexuscore/contracts — public + internal API types, events, permission/feature keys
│  ├─ db-core/          # @nexuscore/db-core — Prisma 6 schema (schema "core"), migrations, seed, client, tenant extension
│  ├─ db-billing/       # @nexuscore/db-billing — Prisma 6 schema (schema "billing"), migrations, seed, client, tenant extension
│  ├─ service-kit/      # @nexuscore/service-kit — shared NestJS infra: config loader, CLS RequestContext, error filter,
│  │                    #   envelope/BigInt interceptors, idempotency interceptor, ServiceToken signer/verifier + guard,
│  │                    #   InternalHttpClient (timeouts, breaker), outbox writer, inbox helper, UsageMeter, health
│  ├─ plugin-sdk/       # manifest validator, defineManifest/defineServerModule/defineWebModule
│  ├─ ui/               # shared React components (AntD theme, PermissionGate, FeatureGate, DataTable)
│  ├─ observability/    # pino + OpenTelemetry bootstrap, propagation helpers for HTTP & BullMQ
│  └─ config/           # tsconfig/ESLint (boundaries)/Prettier/Jest presets
├─ plugins/             # first-party modules (server parts hosted by core-api; web parts by web)
├─ infra/{docker,compose,otel,postgres-init}
├─ e2e/  docs/  .github/workflows/
```

### 4.1 Dependency rules (ESLint boundaries + dependency-cruiser in CI)

| Package | May depend on | Must NOT depend on |
|---|---|---|
| `contracts` | `zod` | everything else |
| `db-core` / `db-billing` | `@prisma/client` (own generated output), `contracts` | each other, apps |
| `service-kit`, `observability` | `contracts`, NestJS, ioredis, jose, pino, OTel | apps, db-* |
| `core-api` | contracts, db-core, service-kit, observability, plugin-sdk, `plugins/*/server` | **db-billing**, billing-service |
| `billing-service` | contracts, db-billing, service-kit, observability, plugin manifests (data only) | **db-core**, core-api |
| `worker` | contracts, service-kit, observability, `@nexuscore/core-api/domain`, `@nexuscore/billing-service/domain` | apps/web |
| `web` | contracts, ui, plugin-sdk (web), `plugins/*/web` | db-*, server apps |

Hard rule: **core code never imports billing code or `db-billing`, and vice versa.** The only shared things are contracts, infra kits, and Redis key conventions defined in contracts.

## 5. Service internals

### 5.1 core-api modules (layers: L0 infra → L1 platform → L2 identity/tenancy → L3 access → L5 extension)

| Module | Layer | Owns tables (`core`) | Notes |
|---|---|---|---|
| CoreModule, ConfigModule, DatabaseModule | L0 | `outbox_events`, `inbox_events`, `idempotency_keys` | from service-kit + `@nexuscore/db-core` |
| AuditLogsModule | L1 | `audit_logs` | also consumes `audit.record_requested` events from billing |
| SettingsModule | L1 | `organization_settings`, `user_settings`, `platform_settings` | billing settings live in billing |
| NotificationsModule | L1 | `notifications`, `notification_preferences`, `notification_deliveries` | consumes `notification.requested` from billing |
| AuthModule, UsersModule | L2 | `users`, `sessions`, `accounts`, `verifications` | Better Auth |
| OrganizationsModule, MembershipsModule, InvitationsModule | L2 | `organizations`, `memberships`, `invitations`, `invitation_roles` | |
| AuthorizationModule, RolesModule, PermissionsModule | L3 | `roles`, `permissions`, `role_permissions`, `membership_roles`, `membership_permission_overrides` | + `InternalAuthzController` (`/internal/v1/authz/*`) |
| EntitlementsClientModule | L3 | — | implements `EntitlementsPort` via billing internal API + Redis snapshot cache (§6.4) |
| ModulesRegistryModule, ModuleInstallationsModule | L5 | `modules`, `module_versions`, `module_dependencies`, `module_installations`, `module_configurations` | plugin host |
| InternalModule | — | — | internal listener `:4100`, ServiceTokenGuard, internal controllers |

### 5.2 billing-service modules

| Module | Owns tables (`billing`) | Notes |
|---|---|---|
| CoreModule, ConfigModule, DatabaseModule | `outbox_events`, `inbox_events`, `idempotency_keys`, `billing_settings` | |
| PrincipalModule | — | `PrincipalGuard`: resolves end-user principal via core-api `/internal/v1/authz/resolve` + Redis cache; provides `@RequirePermissions` semantics identical to core |
| AccountsModule | `billing_accounts` | tenant anchor, billing profile, org mirror fields |
| BillingModule (catalog) | `plans`, `plan_prices` | checkout orchestration (`CheckoutService`) |
| SubscriptionsModule | `subscriptions`, `subscription_events` | state machine |
| EntitlementsModule | `features`, `plan_entitlements`, `organization_entitlement_overrides` | snapshot + internal API |
| UsageModule | `usage_records`, `usage_counters` | |
| PaymentsModule | `payments`, `refunds`, `payment_methods`, `billing_customers`, `webhook_events` | provider adapters, `WebhooksController` |
| InvoicesModule | `invoices`, `invoice_items`, `invoice_number_sequences` | |
| AdminBillingModule | — | `/api/v1/admin/billing/*` controllers |
| InternalModule | — | listener `:4200`: `/internal/v1/entitlements/*`, `/internal/v1/accounts/*` |

The 22 backend modules of the Backend Agent brief map as: Core/Config/Database (both services), Auth, Users, Organizations, Memberships, Invitations, Authorization, Roles, Permissions, AuditLogs, Settings, Notifications, ModulesRegistry, ModuleInstallations → **core-api**; Subscriptions, Billing, Payments, Invoices, Entitlements, Usage → **billing-service**.

### 5.3 Module folder structure (both services)

```
src/modules/<module>/
├─ <module>.module.ts
├─ controllers/   # public: /api/v1/...; admin: /api/v1/admin/...; internal: /internal/v1/... (InternalModule only)
├─ dto/           # nestjs-zod DTOs from @nexuscore/contracts
├─ application/   # use cases, transactions, outbox writes
├─ domain/        # framework-free logic (state machines, policies, resolver)
├─ infrastructure/# repositories (tenant client), adapters, internal API clients
├─ events/        # event producers/consumer handlers (handlers executed by worker)
├─ jobs/          # job names, payloads, producers (processors registered in worker)
└─ __tests__/
```
`src/domain.ts` exports a `CoreDomainModule` / `BillingDomainModule` (services, repositories, consumer handlers, job handlers — no HTTP controllers) that the worker imports.

### 5.4 Request pipeline (identical in both HTTP services, from service-kit)

Middleware (helmet, requestId, pino-http, CLS, raw body for webhooks) → guards: Throttler → **Session** (core: Better Auth; billing: `PrincipalGuard` via core internal API) → PlatformRole (admin routes) → **TenantContext** (core: DB membership check; billing: principal returned by core) → **Permissions** → **Entitlement** → ModuleActive (core) → Zod pipe → interceptors (Idempotency, envelope, BigInt) → exception filter (error envelope). Internal listener: ServiceTokenGuard only (+ scope check).

## 6. Inter-service communication

### 6.1 Edge routing (Next.js rewrites; same rules mirrored in ingress for direct API access)

| Path | Target |
|---|---|
| `/api/v1/webhooks/:provider` | billing-service (ingress routes directly; never via Next.js) |
| `/api/v1/orgs/:orgId/billing/**` | billing-service |
| `/api/v1/public/plans` | billing-service |
| `/api/v1/admin/billing/**` | billing-service |
| `/api/auth/**`, all other `/api/v1/**` | core-api |
| `/internal/**` | **never routed** (internal ports only) |

### 6.2 Internal APIs (contracts: `packages/contracts/src/internal/*`)

| Provider | Endpoint | Consumer | Purpose | Cache |
|---|---|---|---|---|
| core-api | `POST /internal/v1/authz/resolve` | billing | session cookie (+ optional orgId) → `ResolvedPrincipal` (user, platformRole, membership, compiled permission set, authzVersion, userVersion) | billing Redis `bctx:v1:{tokenHash}:{orgId}:{authzVer}:{userVer}` 60 s |
| core-api | `GET /internal/v1/organizations/:orgId` | billing | org summary (name, slug, status) | event mirror on `billing_accounts` |
| core-api | `GET /internal/v1/organizations/:orgId/usage-gauges` | billing | current gauge values (`limit.members`, `limit.installed_modules`, module gauges like `limit.projects`) for downgrade validation | none |
| core-api | `GET /internal/v1/organizations/:orgId/billing-contacts` | billing, worker | users holding `billing.manage` (ids, emails) for invoices/dunning | 5 min |
| billing | `GET /internal/v1/entitlements/:orgId` | core, worker | `EntitlementSnapshotResponse` (snapshot + subscription summary + version) | core Redis `ent:v1:{orgId}:{entVer}` 10 min + last-known-good |
| billing | `GET /internal/v1/accounts/:orgId/deletion-eligibility` | core | open invoices / live paid subscription? | none |
| billing | `POST /internal/v1/accounts/:orgId/ensure` | core (repair), worker | idempotent billing-account provisioning (saga repair) | – |

### 6.3 Events (contracts: `packages/contracts/src/events/*`)

Producer → consumers (via worker, BullMQ queue per consumer, inbox dedupe):

| Event | Producer | Consumers & effect |
|---|---|---|
| `organization.created` | core | billing: ensure `billing_account`, start default plan (free or trial per `billing.default_plan_key`) |
| `organization.updated` | core | billing: update `organization_name` mirror |
| `organization.status_changed` (suspended/reactivated) | core | billing: mirror status (suspended orgs: renewals continue, notifications paused) |
| `organization.deleted` | core | billing: cancel live subscription (`cancelled_by_admin`/`organization_deleted`), close account |
| `authorization.changed` | core | billing: (Redis keys already bumped synchronously) no-op safety eviction |
| `user.updated` (email) | core | billing: refresh billing contact snapshots on open invoices (none if billing email set) |
| `subscription.status_changed`, `subscription.plan_changed` | billing | core: audit; notifications |
| `entitlements.changed` `{organizationId, version}` | billing | core: update `organizations.entitlements_version` mirror, set Redis `ent:ver`, evaluate module installations (deactivate on lost required feature) |
| `payment.succeeded` / `payment.failed`, `invoice.finalized` / `invoice.overdue` | billing | core notifications (billing contacts) |
| `audit.record_requested` | billing | core AuditLogs: insert audit row (actor, action, resource, metadata) |
| `notification.requested` | billing | core Notifications: create in-app + email deliveries |
| `module.installed` / `module.uninstalled` | core | (no billing consumer in MVP; gauges are pulled) |

### 6.4 Entitlement checks from core-api

`EntitlementsPort` (core) = `EntitlementsClient`:
1. Read `ent:ver:{orgId}` from Redis (written by billing right after commit; fallback: `organizations.entitlements_version` mirror).
2. Read `ent:v1:{orgId}:{ver}`; miss → `GET billing /internal/v1/entitlements/:orgId` → cache (10 min) and also store `ent:lkg:{orgId}` (last-known-good, 24 h).
3. Limit checks (`assertWithinLimit`): gauge counted in core under advisory lock, compared with snapshot limit.

### 6.5 Failure modes

| Failure | Behaviour |
|---|---|
| billing-service down | Core works: sign-in, orgs, members (read), roles, settings, audit, modules (read & use of already-ACTIVE modules). Entitlement **reads** use last-known-good snapshot. **Mutations gated by limits/features fail closed** with 503 `DEPENDENCY_UNAVAILABLE` if no current-version snapshot is cached; with a current-version cached snapshot they proceed. Billing UI shows "billing temporarily unavailable". |
| core-api down | Billing public routes fail (no principal resolution → 503); **webhooks keep being accepted** and processed (no core dependency); renewals/dunning continue; billing → core events queue up in BullMQ / outbox until core consumers succeed. |
| worker down | APIs work; outbox rows accumulate (PENDING); emails, renewals, consumers delayed; health alerting on outbox age > 2 min. |
| Redis down | Rate limits fail open for authenticated reads, closed for auth endpoints; caches bypassed (direct DB / internal calls); queues stop → worker paused; readiness reports degraded. |
| Postgres down | All services not ready (503). |
| Internal call slow | timeouts (≤ 800 ms) + circuit breaker → treated as "dependency down" above. |

## 7. Sagas (choreographed, ADR-0015)

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant C as core-api
  participant W as worker
  participant B as billing (domain via worker)
  U->>C: POST /api/v1/orgs
  C->>C: tx: org + owner membership + roles + settings + audit + outbox(organization.created)
  C-->>U: 201 org (entitlements: fallback until provisioned)
  W->>W: relay core outbox → queue events.billing
  W->>B: consumer billing.org-provisioning (inbox dedupe)
  B->>B: tx: ensure billing_account; start default plan (free active / trial); entitlements_version=1; outbox(entitlements.changed, subscription.status_changed)
  B->>B: post-commit SET ent:ver:{org}=1
  W->>C: consumer core.entitlements-mirror: org.entitlements_version=1, module re-evaluation
```

| Saga | Steps | Failure handling |
|---|---|---|
| **Org provisioning** | core creates org → `organization.created` → billing ensures account + default subscription → `entitlements.changed` → core mirror | Until done, billing internal API returns the **fallback plan snapshot** for unknown orgs (`source: fallback_plan`), so core never blocks. Repair: worker job `billing.provisioning-scan` (hourly) calls `ensure` for orgs created > 10 min ago without `entitlements_version > 0` mirror. |
| **Org deletion** | core: `GET deletion-eligibility` (must be eligible) → soft-delete org → `organization.deleted` → billing cancels live subscription, closes account | If billing unreachable → deletion refused (503). If consumer fails → retries; status `DELETED` in core already blocks all access. |
| **Member removal** | core-only (no seat billing in MVP): membership REMOVED + `authz_version++` + Redis version key | Billing principal cache invalidated by version key immediately. |
| **Module install** | core: permission → entitlement (fresh snapshot required, else 503) → dependencies → limit under lock → INSTALLING → worker hooks → ACTIVE | Entitlement later lost → `entitlements.changed` consumer sets installation INACTIVE (`entitlement_lost`). |
| **Payment → entitlements** | billing applies payment → subscription transition → `entitlements_version++` → event | core sees new version via Redis immediately; mirror updated by event. |

## 8. Request lifecycles

**Core route** (`PATCH /api/v1/orgs/{o}/members/{m}`): web rewrite → core-api → Better Auth session (Redis secondary storage) → org + membership + `authz_version` → compiled permission set (Redis `authz:v1:{o}:{m}:{v}`) → deny-precedence check → service tx (+ audit + outbox) → 200.

**Billing route** (`POST /api/v1/orgs/{o}/billing/subscription/checkout`):

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant W as web
  participant BS as billing-service
  participant R as Redis
  participant C as core-api (internal)
  participant P as Provider
  B->>W: POST /api/v1/orgs/{o}/billing/subscription/checkout (cookie, Idempotency-Key)
  W->>BS: rewrite (+ X-Request-Id, traceparent)
  BS->>R: MGET authz:ver:{o}, user:ver:{uid?}, sess:revoked:{tokenHash}
  BS->>R: GET bctx:v1:{tokenHash}:{o}:{ver}:{uver}
  alt miss
    BS->>C: POST /internal/v1/authz/resolve {cookie, orgId} (Service JWT)
    C-->>BS: ResolvedPrincipal (membership ACTIVE, permissions, versions)
    BS->>R: SET bctx… 60s
  end
  BS->>BS: require billing.manage (deny precedence evaluated by core-compiled set)
  BS->>BS: tx: invoice + payment(PENDING) + outbox(audit.record_requested)
  BS->>P: createCheckoutSession
  BS-->>W: { checkoutUrl }
```

## 9. Worker

NestJS application context importing `CoreDomainModule` and `BillingDomainModule` (each with its own Prisma client and DB role) plus processors in `apps/worker/src/processors`.

| Queue | Jobs |
|---|---|
| `outbox.core`, `outbox.billing` | relay (repeatable 1–2 s, `FOR UPDATE SKIP LOCKED`) → publish to consumer queues by `EVENT_SUBSCRIPTIONS` |
| `events.core` | core consumers: entitlements mirror, module re-evaluation, audit ingest, notification ingest |
| `events.billing` | billing consumers: org provisioning, org mirror updates, org deletion |
| `billing.webhooks` | `webhook.process` (jobId = webhookEventId) |
| `billing.lifecycle` | renewal-scan, trial-expiry-scan, grace-scan, suspension-scan, apply-scheduled-changes, provisioning-scan |
| `billing.collection` | invoice.collect, payment.reconcile-scan, payment.reconcile |
| `billing.documents` | invoice.render-pdf |
| `events.notifications` | `notification.deliver-email` (core-domain consumer, core DB role): `notification.email_requested` outbox events from core-api (verify / reset / invite emails) → Mailer port → SMTP |
| `tenancy` | invitation.expire-scan, organization.purge-deleted, override.expire-scan |
| `usage` | usage.flush-counters (Redis → `billing.usage_counters`) |
| `modules` | module.lifecycle hooks |
| `maintenance` | idempotency/inbox/outbox cleanup, audit retention (400 days) |

Every job payload carries `traceparent`, `requestId?`, `organizationId?`. Processors are idempotent; deterministic job ids where duplicates are possible; 5 attempts with exponential backoff; failures alert.

## 10. Frontend structure (`apps/web`)

Unchanged in shape from revision 1; billing pages call `/api/v1/orgs/:orgId/billing/*` (same origin, routed to billing-service).

```
src/app/(marketing)/{page.tsx, pricing/}            # pricing → GET /api/v1/public/plans (billing)
src/app/(auth)/{login,register,forgot-password,reset-password,verify-email,invitations/[token]}
src/app/(app)/select-organization/ · account/ · o/[orgSlug]/{page, members, invitations, roles,
      settings, billing/{subscription, plans, invoices, invoices/[id], payment-methods, usage},
      modules, audit-logs, notifications, m/[moduleKey]/[[...path]]}
src/app/(admin)/admin/{organizations, users, plans, subscriptions, payments, modules, settings, activity}
src/features/<feature>/  src/lib/{api-client.ts, auth-client.ts, query-keys.ts, navigation.ts}  src/stores/
next.config.ts rewrites per §6.1 (CORE_API_URL, BILLING_API_URL env)
```
`GET /api/v1/orgs/:orgId/context` (core) remains the single workspace bootstrap; core composes the entitlement snapshot and subscription summary from its billing snapshot cache (degraded flag when stale).

## 11. Observability

* **Tracing**: OpenTelemetry in every service (`@nexuscore/observability`), W3C `traceparent` propagated: browser→web→service (HTTP auto-instrumentation), service→service internal calls (HTTP), outbox rows (`traceparent` column) → relay → BullMQ job data → consumer spans (linked), webhook ingest → processing job. Service names: `nexuscore-web`, `nexuscore-core-api`, `nexuscore-billing-service`, `nexuscore-worker`.
* **Logs**: pino JSON with `service`, `requestId`, `traceId`, `spanId`, `userId`, `organizationId`, `membershipId`; redaction rules as in SECURITY §3.5. `X-Request-Id` forwarded on internal calls.
* **Metrics**: RED per route and per internal endpoint, `internal_client_requests_total{target,outcome}`, `circuit_breaker_state{target}`, `outbox_pending{service}`, `outbox_oldest_age_seconds{service}`, `event_consumer_lag{queue}`, `authz_cache_hit_ratio{service}`, `entitlement_snapshot_stale_total`, webhook/payment/subscription counters. **Implemented (P12-2)** as OTel metrics over the same OTLP pipeline, exposed in Prometheus format by the collector (no `/metrics` server in the apps): HTTP RED histogram, outbox backlog/age, BullMQ queue depth and job outcomes, authz cache lookups, payment-webhook outcomes. Catalog, dashboards and alert runbook: [OPERATIONS.md §6-§7](./OPERATIONS.md); not yet instrumented: internal client/circuit-breaker metrics, consumer lag.
* **Health**: `/health/live`, `/health/ready` (own schema + Redis; billing also reports core reachability as *degraded*, not *down*, and vice versa).

## 12. Configuration

Zod-validated env per service. Key variables:
`CORE_DATABASE_URL` (`postgresql://nexus_core:…@postgres:5432/nexuscore?schema=core`), `BILLING_DATABASE_URL` (`…nexus_billing…?schema=billing`), `REDIS_URL`, `APP_URL`, `CORE_API_URL`, `CORE_INTERNAL_URL`, `BILLING_API_URL`, `BILLING_INTERNAL_URL`, `SERVICE_NAME`, `SERVICE_PRIVATE_KEY` (Ed25519, PEM), `SERVICE_TRUSTED_KEYS` (JSON `{iss: {kid: publicKeyPem}}`), `INTERNAL_TLS_ENABLED`, `BETTER_AUTH_SECRET` (core only), provider secrets (billing + worker only), `SMTP_URL`, `S3_*`, `OTEL_EXPORTER_OTLP_ENDPOINT`.

## 13. Local Docker Compose topology (`infra/compose/docker-compose.yml`)

| Service | Image | Ports | Depends on |
|---|---|---|---|
| postgres | postgres:16 | 5432 | — (init script `infra/postgres-init/01-schemas.sql`: create DB `nexuscore`, schemas `core`, `billing`, roles `nexus_core`, `nexus_billing`, `nexus_migrator_core`, `nexus_migrator_billing` with schema-scoped grants) |
| redis | redis:7 (AOF) | 6379 | — |
| mailpit | axllent/mailpit | 1025 / 8025 | — |
| minio | minio/minio | 9000 / 9001 | — |
| otel-collector + jaeger | otel/opentelemetry-collector-contrib, jaegertracing/all-in-one | 4317/4318, 16686 | — |
| migrate-core / migrate-billing | app images (one-shot `prisma migrate deploy`) | — | postgres healthy |
| core-api | `infra/docker/core-api.Dockerfile` | 4000, 4100 (internal network only) | migrate-core, redis |
| billing-service | `infra/docker/billing-service.Dockerfile` | 4300, 4200 (internal) | migrate-billing, redis |
| worker | `infra/docker/worker.Dockerfile` | 4400 | both migrations, redis |
| web | `infra/docker/web.Dockerfile` | 3000 | core-api, billing-service |

Two Docker networks: `edge` (web, core-api:4000, billing-service:4300) and `internal` (all services; internal ports bound only here). For `pnpm dev`, services run on the host and Compose provides only the infra containers.

## 14. Deployment

Container images per deployable; migrations run as separate one-off jobs per schema before rolling out the owning service (and the worker). Services scale horizontally and independently; billing secrets are mounted only into billing-service and worker. Postgres with PITR; Redis with AOF.

**Internal mTLS (staging, planned for Phase 12 deployment).** Internal REST is authenticated by signed service tokens today (ADR-0014) over HTTP on private ports. For staging/production, transport mTLS is added at deployment time: either a mesh/sidecar terminating mutual TLS in front of the internal listeners (no application change) or native TLS on the internal listener behind `INTERNAL_TLS_*` (currently rejected at boot until implemented). Certificates come from a private CA with automatic rotation; the service-token check stays on regardless. Details and acceptance checks: SECURITY §3.10a.

**Row-Level Security.** Tenant tables in both schemas are protected by Postgres RLS (MULTI-TENANCY §8); services connect with non-owner roles and set the tenant context per transaction. Worker and platform-admin paths use an explicit bypass.

## 15. Decision index

| ADR | Decision |
|---|---|
| 0001 | Modular monolith — **superseded by 0012** (rules still apply inside each service) |
| 0002 | pnpm workspaces + Turborepo |
| 0003 | Tenant context via URL path |
| 0004 | Better Auth for identity (in core-api); NexusCore owns tenancy |
| 0005 | RBAC with scoped roles, overrides, explicit deny precedence |
| 0006 | Provider-independent payments; app-managed subscriptions |
| 0007 | First-party in-process modules (hosted by core-api) |
| 0008 | PostgreSQL + Prisma 6, UUIDv7, BigInt minor-unit money |
| 0009 | Zod contracts package |
| 0010 | Domain events + outbox + BullMQ (extended by 0015) |
| 0011 | App-level tenant isolation, RLS later |
| 0012 | Three backend services: core-api, billing-service, worker |
| 0013 | One Postgres instance, schema + Prisma project per service |
| 0014 | Internal REST with signed service tokens, mTLS-ready |
| 0015 | Cross-service consistency: outbox/inbox, choreographed sagas |
