# NexusCore — System Architecture

Status: **Draft for review (Phase 1)** · Owner: System Architect

This is the single source of truth for system structure. Detailed designs live in:
[DATABASE](./DATABASE.md) · [ERD](./ERD.md) · [API-CONTRACTS](./API-CONTRACTS.md) · [MULTI-TENANCY](./MULTI-TENANCY.md) · [AUTHORIZATION](./AUTHORIZATION.md) · [BILLING](./BILLING.md) · [PLUGIN-ARCHITECTURE](./PLUGIN-ARCHITECTURE.md) · [SECURITY](./SECURITY.md) · [ADRs](./ADRs/)

---

## 1. Architectural style

* **Modular monolith** (ADR-0001): one NestJS API process hosting all core domain modules and first-party business modules, plus one background worker process. Modules communicate through explicit exported services and domain events, never through each other's tables.
* **Three deployables**: `web` (Next.js), `api` (NestJS HTTP), `worker` (NestJS standalone + BullMQ). All stateless; state lives in PostgreSQL and Redis.
* **pnpm workspaces + Turborepo monorepo** (ADR-0002).
* **Contracts first**: Zod schemas and TypeScript types in `@nexuscore/contracts` are shared by web, api, worker and plugins (ADR-0009).
* **Org context in the URL path** `/api/v1/orgs/:orgId/...` (ADR-0003).
* **Better Auth** for identity and sessions only; NexusCore owns organizations, memberships, invitations and authorization (ADR-0004).

## 2. System context diagram

```mermaid
flowchart LR
  subgraph Clients
    B[Browser<br/>Org users / Platform admins]
  end

  subgraph Edge
    LB[Reverse proxy / LB<br/>TLS termination]
  end

  subgraph NexusCore
    WEB[apps/web<br/>Next.js App Router<br/>SSR + client]
    API[apps/api<br/>NestJS modular monolith<br/>REST /api/v1 + Better Auth /api/auth]
    WRK[apps/worker<br/>NestJS + BullMQ processors]
  end

  subgraph Data
    PG[(PostgreSQL 16<br/>system of record)]
    RD[(Redis 7<br/>cache · queues · rate limits · sessions secondary storage)]
    OBJ[(Object storage S3-compatible<br/>logos · invoice PDFs)]
  end

  subgraph External
    STRIPE[Stripe]
    CHAPA[Chapa]
    ARIF[ArifPay]
    SMTP[Email provider SMTP]
    OTEL[OTel Collector<br/>traces · metrics · logs]
  end

  B -->|HTTPS| LB --> WEB
  WEB -->|/api/* rewrite same-origin| API
  B -.->|hosted checkout redirect| STRIPE & CHAPA & ARIF
  API --> PG
  API --> RD
  API --> OBJ
  API -->|checkout / verify / refund| STRIPE & CHAPA & ARIF
  STRIPE & CHAPA & ARIF -->|webhooks /api/v1/webhooks/:provider| LB --> API
  API -->|enqueue jobs, outbox| RD
  WRK --> RD
  WRK --> PG
  WRK --> OBJ
  WRK -->|renewal charges / reconciliation| STRIPE & CHAPA & ARIF
  WRK --> SMTP
  API & WRK & WEB -->|OTLP| OTEL
```

**Same-origin API**: the browser only talks to the web origin. Next.js rewrites `/api/:path*` to the API service, so Better Auth cookies are first-party (`SameSite=Lax`, `HttpOnly`, `Secure`) and no CORS is needed in production. The API also accepts direct traffic (e.g. webhooks, e2e tests) on its own host.

## 3. Monorepo layout

```
nexuscore/
├─ apps/
│  ├─ web/                    # Next.js App Router (frontend + platform admin UI)
│  ├─ api/                    # NestJS HTTP API (all domain modules live here)
│  └─ worker/                 # NestJS standalone app: BullMQ processors + schedulers
├─ packages/
│  ├─ contracts/              # @nexuscore/contracts — Zod schemas, TS types, constants (no runtime deps but zod)
│  ├─ database/               # @nexuscore/database — prisma/schema.prisma, migrations, seed, PrismaClient factory, tenant extension
│  ├─ plugin-sdk/             # @nexuscore/plugin-sdk — ModuleManifest types/validator, defineModule(), server & web extension points
│  ├─ ui/                     # @nexuscore/ui — shared React components (AntD theme, PermissionGate, DataTable, …)
│  ├─ observability/          # @nexuscore/observability — pino logger factory, OTel SDK bootstrap, shared log fields
│  └─ config/                 # @nexuscore/config — tsconfig bases, ESLint flat configs (incl. boundary rules), Prettier, Jest presets
├─ plugins/
│  ├─ project-management/     # first-party module: manifest.ts, server/ (Nest module), web/ (routes, components)
│  └─ reporting-analytics/    # first-party module
├─ infra/
│  ├─ docker/                 # Dockerfiles (api, worker, web), multi-stage, non-root
│  ├─ compose/                # docker-compose.yml (postgres, redis, mailpit, minio, otel-collector, jaeger)
│  └─ otel/                   # collector config
├─ e2e/                       # Playwright suites (cross-app)
├─ docs/                      # this documentation
├─ .github/workflows/         # CI/CD
├─ turbo.json  pnpm-workspace.yaml  package.json  .env.example
```

### 3.1 Package rules

| Package | May depend on | Must NOT depend on |
|---|---|---|
| `contracts` | `zod` only | anything else |
| `database` | `@prisma/client`, `contracts` | apps, plugins |
| `plugin-sdk` | `contracts` (types only for server parts; React types for web parts) | `apps/*`, `database` |
| `ui` | `contracts`, `antd`, `react` | `apps/*`, `database` |
| `observability` | pino, OpenTelemetry | apps |
| `apps/api` | all packages, `plugins/*/server` | `apps/web`, `apps/worker` |
| `apps/worker` | all packages, `apps/api` **domain library export only** (`@nexuscore/api/domain`) | `apps/web` |
| `apps/web` | `contracts`, `ui`, `plugin-sdk` (web), `plugins/*/web` | `database`, `apps/api` |
| `plugins/*` | `contracts`, `plugin-sdk`, `ui` (web part); `database` generated types for their own models | core module internals in `apps/api` |

Enforced with ESLint `import/no-restricted-paths` / boundaries config in `@nexuscore/config` and verified in CI.

### 3.2 Turborepo pipeline

`build` depends on `^build`; `db:generate` (prisma generate) runs before `build`/`typecheck`/`test` of anything depending on `database`. Tasks: `lint`, `typecheck`, `test` (unit), `test:int` (needs Postgres/Redis services), `test:e2e`, `build`, `db:generate`, `db:migrate` (non-cached).

## 4. Backend: NestJS module structure (`apps/api`)

### 4.1 Layers and dependency rule

Modules are grouped into layers. **A module may import only modules from its own layer (non-cyclically) or lower layers.** Upward communication uses domain events. Cycles are forbidden (checked by `dependency-cruiser` in CI).

```mermaid
flowchart TB
  subgraph L5[L5 Extension]
    MREG[ModulesRegistryModule]
    MINST[ModuleInstallationsModule]
    PLUG[plugins/*/server modules]
  end
  subgraph L4[L4 Commerce]
    SUBS[SubscriptionsModule]
    BILL[BillingModule]
    PAY[PaymentsModule]
    INV[InvoicesModule]
    ENT[EntitlementsModule]
    USE[UsageModule]
  end
  subgraph L3[L3 Access]
    AZ[AuthorizationModule]
    ROLES[RolesModule]
    PERMS[PermissionsModule]
  end
  subgraph L2[L2 Tenancy & Identity]
    AUTH[AuthModule]
    USERS[UsersModule]
    ORGS[OrganizationsModule]
    MEM[MembershipsModule]
    INVT[InvitationsModule]
  end
  subgraph L1[L1 Platform services]
    AUD[AuditLogsModule]
    SET[SettingsModule]
    NOTIF[NotificationsModule]
  end
  subgraph L0[L0 Infrastructure]
    CORE[CoreModule]
    CFG[ConfigModule]
    DB[DatabaseModule]
  end
  L5 --> L4 --> L3 --> L2 --> L1 --> L0
```

Note: `EntitlementsModule` (L4) is consumed by L2 modules (e.g. invitations need `limit.members`) via the **`EntitlementsPort`** interface defined in CoreModule and bound by EntitlementsModule (dependency inversion), so L2 never imports L4.

### 4.2 Module catalog (the 22 backend modules)

| # | Module | Layer | Owns tables | Exports (public services) | Owner agent |
|---|---|---|---|---|---|
| 1 | CoreModule | L0 | `outbox_events`, `idempotency_keys` | `RequestContext` (CLS), `DomainEventBus`, `OutboxService`, `IdempotencyService`, exception filter, response envelope interceptor, ports (`EntitlementsPort`, `AuthorizationPort`) | Backend |
| 2 | ConfigModule | L0 | — | typed `AppConfig` (Zod-validated env) | Backend |
| 3 | DatabaseModule | L0 | — | `PrismaService`, `TenantPrisma` factory, `TransactionHost` | Backend |
| 4 | AuthModule | L2 | `users`,`sessions`,`accounts`,`verifications` (via Better Auth) | `AuthService` (getSession, revokeSessions), `SessionGuard`, Better Auth handler mount at `/api/auth/*` | Auth & RBAC |
| 5 | UsersModule | L2 | `users` (profile fields), `user_settings` read via Settings | `UsersService` | Auth & RBAC |
| 6 | OrganizationsModule | L2 | `organizations` | `OrganizationsService`, `TenantContextGuard` | Backend |
| 7 | MembershipsModule | L2 | `memberships` | `MembershipsService` | Auth & RBAC |
| 8 | InvitationsModule | L2 | `invitations`,`invitation_roles` | `InvitationsService` | Auth & RBAC |
| 9 | AuthorizationModule | L3 | — (reads roles/permissions/overrides) | `AuthorizationService` (`can`, `assert`, `getEffectivePermissions`), `PermissionsGuard`, decorators | Auth & RBAC |
| 10 | RolesModule | L3 | `roles`,`role_permissions`,`membership_roles` | `RolesService` | Auth & RBAC |
| 11 | PermissionsModule | L3 | `permissions`,`membership_permission_overrides` | `PermissionCatalogService`, `OverridesService` | Auth & RBAC |
| 12 | SubscriptionsModule | L4 | `subscriptions`,`subscription_events` | `SubscriptionsService`, `SubscriptionStateMachine` | Billing |
| 13 | BillingModule | L4 | `plans`,`plan_prices`,`billing_profiles`,`billing_customers` | `PlansService`, `CheckoutService` (orchestrates subscription+invoice+payment) | Billing |
| 14 | PaymentsModule | L4 | `payments`,`refunds`,`payment_methods`,`webhook_events` | `PaymentsService`, `PaymentProviderRegistry`, provider adapters (`stripe/`,`chapa/`,`arifpay/`,`manual/`), `WebhooksController` | Billing |
| 15 | InvoicesModule | L4 | `invoices`,`invoice_items`,`invoice_number_sequences` | `InvoicesService` | Billing |
| 16 | EntitlementsModule | L4 | `features`,`plan_entitlements`,`organization_entitlement_overrides` | `EntitlementsService` (implements `EntitlementsPort`), `EntitlementGuard` | Billing |
| 17 | AuditLogsModule | L1 | `audit_logs` | `AuditService.record()` | Backend |
| 18 | SettingsModule | L1 | `organization_settings`,`user_settings`,`platform_settings` | `SettingsService`, `SettingsRegistry` | Backend |
| 19 | NotificationsModule | L1 | `notifications`,`notification_preferences`,`notification_deliveries` | `NotificationsService.notify()` | Backend |
| 20 | ModulesRegistryModule | L5 | `modules`,`module_versions`,`module_dependencies` | `ModuleRegistryService` | Plugin |
| 21 | ModuleInstallationsModule | L5 | `module_installations`,`module_configurations` | `ModuleInstallationsService`, `ModuleActiveGuard` | Plugin |
| 22 | UsageModule | L4 | `usage_records`,`usage_counters` | `UsageService` (record, current) | Billing |

Plus `HealthModule` (terminus: `/health/live`, `/health/ready`) and `AdminModule` (composition of platform-admin controllers that call the services above; no own tables).

**Table ownership rule:** only the owning module's repositories read/write its tables. Others call its exported service. Exception: `AuthorizationModule` reads RBAC tables owned by Roles/Permissions through their repositories' read APIs.

### 4.3 Internal structure of a module

```
apps/api/src/modules/<module>/
├─ <module>.module.ts
├─ controllers/            # HTTP only: parse, guard, call service, map to contract DTO
│  ├─ <x>.controller.ts           # org routes  /api/v1/orgs/:orgId/...
│  └─ admin-<x>.controller.ts     # platform routes /api/v1/admin/...
├─ dto/                    # nestjs-zod DTO classes created from @nexuscore/contracts schemas
├─ application/            # services (use cases), transaction boundaries, event emission
├─ domain/                 # pure logic: entities, value objects, state machines, policies (no Nest/Prisma imports)
├─ infrastructure/         # repositories (Prisma), provider adapters, mappers
├─ events/                 # event payload types + handlers (@OnEvent)
├─ jobs/                   # job names + payload types + producers (processors live in apps/worker)
└─ __tests__/              # unit tests; integration tests in apps/api/test/
```

Rules: controllers contain no business logic; domain/ is framework-free and unit-tested; repositories receive a `TenantContext` (or explicit `organizationId`) for every tenant-owned query (see MULTI-TENANCY §4).

### 4.4 Cross-cutting pipeline (global providers)

Order of execution for every HTTP request:

1. **Middleware**: `helmet`, `requestId` (accept/emit `X-Request-Id`, UUID), `pino-http`, CLS context init (`nestjs-cls`), raw-body capture for `/api/v1/webhooks/*`.
2. **Guards** (global, in this order; each opt-out via decorator):
   1. `ThrottlerGuard` (Redis store) — per IP and per user.
   2. `SessionGuard` — resolves Better Auth session; skips `@Public()`.
   3. `PlatformRoleGuard` — only on `/admin/*` (`@PlatformRoles(...)`).
   4. `TenantContextGuard` — for routes with `:orgId`: validate UUID, load org (status ACTIVE unless `@AllowSuspendedOrg()`), load ACTIVE membership, populate `RequestContext.tenant`.
   5. `PermissionsGuard` — evaluates `@RequirePermissions()` / `@RequireAnyPermission()`.
   6. `EntitlementGuard` — evaluates `@RequireFeature()`.
   7. `ModuleActiveGuard` — for module routes `/orgs/:orgId/m/:moduleKey/*`.
3. **Pipes**: global `ZodValidationPipe` (nestjs-zod).
4. **Interceptors**: `IdempotencyInterceptor` (routes with `@Idempotent()`), `ResponseEnvelopeInterceptor`, `BigIntSerializationInterceptor`, timing/metrics.
5. **Exception filter**: `GlobalExceptionFilter` → error envelope (API-CONTRACTS §3), logs 5xx with stack, never leaks internals.

### 4.5 Request lifecycle

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant W as Next.js (web)
  participant A as NestJS API
  participant R as Redis
  participant P as PostgreSQL

  B->>W: PATCH /api/v1/orgs/{orgId}/members/{id} (cookie)
  W->>A: rewrite (same origin), forwards cookie + X-Request-Id
  A->>A: middleware: requestId, logger, CLS, helmet
  A->>R: throttle counter
  A->>R: Better Auth session lookup (secondary storage)
  alt cache miss
    A->>P: SELECT session by token
  end
  A->>P: TenantContextGuard: org + membership (ACTIVE)
  A->>R: authz:{orgId}:{membershipId}:v{authzVersion}
  alt miss
    A->>P: load roles, role_permissions, overrides
    A->>R: SET compiled permission set (TTL 10m)
  end
  A->>A: PermissionsGuard: members.update → ALLOW (deny precedence)
  A->>A: ZodValidationPipe(body)
  A->>P: BEGIN; service logic via tenant-scoped repos; audit_logs + outbox_events INSERT; COMMIT
  A-->>W: 200 { data: {...} }
  W-->>B: 200
  Note over A,R: Outbox relay (worker) publishes events → BullMQ → notifications, cache bumps
```

## 5. Background worker (`apps/worker`)

NestJS `createApplicationContext` app importing `@nexuscore/api/domain` (the API's domain modules without HTTP bootstrap) plus processor classes in `apps/worker/src/processors/`. Producers live in the owning API module (`jobs/`); processors live in the worker and call domain services.

| Queue | Jobs | Trigger |
|---|---|---|
| `outbox` | `outbox.relay` | repeatable every 2 s; claims `PENDING` outbox rows `FOR UPDATE SKIP LOCKED`, dispatches to target queues / in-process handlers |
| `billing.webhooks` | `webhook.process` (jobId = webhookEventId) | enqueued by `WebhooksController` |
| `billing.lifecycle` | `subscription.renewal-scan`, `subscription.trial-expiry-scan`, `subscription.grace-scan`, `subscription.suspension-scan`, `subscription.apply-scheduled-changes` | repeatable (every 5–15 min) |
| `billing.collection` | `invoice.collect` (off-session charge or send payment link), `payment.reconcile-scan`, `payment.reconcile` | lifecycle jobs / repeatable 15 min |
| `billing.documents` | `invoice.render-pdf` | on invoice finalisation |
| `notifications` | `notification.deliver-email` | on notify() with EMAIL channel |
| `tenancy` | `invitation.expire-scan`, `organization.purge-deleted`, `override.expire-scan` | repeatable hourly/daily |
| `usage` | `usage.flush-counters` (Redis → `usage_counters`) | repeatable 1 min |
| `modules` | `module.lifecycle` (run install/activate/uninstall hooks) | on installation state changes |
| `maintenance` | `idempotency.cleanup`, `audit.retention` | daily |

Job conventions: idempotent processors, deterministic `jobId` where duplicates are possible, exponential backoff (5 attempts), dead-letter = failed set + alert, every job carries `{ requestId?, organizationId?, traceparent }` for correlation.

## 6. Domain events & outbox

* In-process: `DomainEventBus` (EventEmitter2) for synchronous same-transaction side effects (e.g. bump `authz_version`).
* Durable: anything that must happen after commit (emails, cache invalidation broadcast, module hooks, webhooks out) is written to `outbox_events` **in the same transaction** as the state change, then relayed by the worker (ADR-0010).
* Event naming: `<aggregate>.<past_tense_verb>` — e.g. `membership.removed`, `subscription.status_changed`, `payment.succeeded`, `module.installed`. Payload types are defined in `@nexuscore/contracts/events`.

## 7. Frontend: Next.js application structure (`apps/web`)

```
apps/web/
├─ src/app/
│  ├─ (marketing)/                 # public, SSR/SSG
│  │  ├─ page.tsx                  # landing
│  │  └─ pricing/page.tsx          # reads GET /api/v1/plans (public)
│  ├─ (auth)/
│  │  ├─ login/  register/  forgot-password/  reset-password/  verify-email/
│  │  └─ invitations/[token]/page.tsx   # invitation acceptance
│  ├─ (app)/
│  │  ├─ layout.tsx                # session required (server check via /api/v1/me), providers
│  │  ├─ select-organization/page.tsx  # org picker / create org
│  │  ├─ account/                  # personal settings, sessions, notification prefs
│  │  └─ o/[orgSlug]/              # org workspace (slug in UI URL; API uses orgId)
│  │     ├─ layout.tsx             # resolves slug→orgId, loads /orgs/:orgId/context, builds nav
│  │     ├─ page.tsx               # overview
│  │     ├─ members/  invitations/  roles/  roles/[roleId]/
│  │     ├─ settings/              # general, security
│  │     ├─ billing/               # subscription, plans (change), invoices, invoices/[id], payment-methods, usage
│  │     ├─ modules/               # marketplace, installed, [moduleKey]/settings
│  │     ├─ audit-logs/  notifications/
│  │     └─ m/[moduleKey]/[[...path]]/page.tsx   # module route host → plugin web registry
│  └─ (admin)/admin/               # platform admin; guarded by platformRole
│     ├─ organizations/  users/  plans/  subscriptions/  payments/  modules/  settings/  activity/
├─ src/features/<feature>/         # feature-based: api hooks (TanStack Query), components, schemas, store
│  ├─ auth/ organizations/ members/ roles/ billing/ modules/ audit/ notifications/ settings/ admin/
├─ src/lib/
│  ├─ api-client.ts                # typed fetch wrapper: base /api/v1, envelope unwrap, ApiError, X-Request-Id
│  ├─ auth-client.ts               # better-auth/react createAuthClient({ baseURL: '/api/auth' })
│  ├─ query-keys.ts                # ['orgs', orgId, 'members', params] — always include orgId
│  └─ navigation.ts                # buildNavigation(coreNav, installedModuleNav, effectivePermissions, orgSettings)
├─ src/stores/                     # Zustand: UI-only state (sidebar, active org id cache). Never permissions/subscription truth.
└─ middleware.ts                   # redirect unauthenticated users (cookie presence only; real check is server-side)
```

Rules:
* Server Components fetch with the incoming cookie forwarded; Client Components use TanStack Query through `api-client`.
* Active organization = the `orgSlug` route segment; the store only caches the resolved `orgId`. Switching orgs = navigating to another slug, and clears org-scoped query caches.
* `GET /api/v1/orgs/:orgId/context` returns membership, effective permissions, entitlements summary, installed modules + navigation — the single bootstrap call for the workspace layout.
* `<PermissionGate permission="members.update">` and `<FeatureGate feature="flag.custom_roles">` are UX only.
* Module UIs register via `plugins/<key>/web/index.ts` exporting `defineWebModule({ key, routes, components })`, statically imported into `src/modules.generated.ts` (build-time registry, no remote code loading).

## 8. Observability

* **Logs**: pino JSON to stdout; fields `time, level, msg, service, env, requestId, traceId, spanId, userId, organizationId, membershipId, route, statusCode, durationMs`. Redaction paths: `req.headers.cookie`, `authorization`, `*.password`, `*.token`, `*.secret`, card-like fields.
* **Traces**: OpenTelemetry Node SDK (`@nexuscore/observability/otel`) loaded before app bootstrap; instrumentations: http, express, nestjs-core, pg/prisma, ioredis, bullmq (propagate `traceparent` in job data). OTLP exporter → collector.
* **Metrics**: OTel metrics — HTTP RED metrics, `authz_decisions_total{decision}`, `authz_cache_hit_ratio`, `webhook_events_total{provider,status}`, `payments_total{provider,status}`, `queue_jobs_total{queue,status}`, `subscription_transitions_total{from,to}`.
* **Health**: `/health/live` (process), `/health/ready` (Postgres `SELECT 1`, Redis `PING`); worker exposes the same on a small HTTP port for orchestration.
* **Audit ≠ logs**: business/security events go to `audit_logs` (durable, queryable by tenants); logs are operational.

## 9. Configuration & environments

* All config via environment variables validated with Zod at boot (fail fast). `.env.example` documents every variable. Secrets come from the platform secret store in prod; never committed.
* Key variables: `DATABASE_URL`, `REDIS_URL`, `APP_URL` (web origin), `API_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `CHAPA_SECRET_KEY`, `CHAPA_WEBHOOK_SECRET`, `ARIFPAY_API_KEY`, `SMTP_URL`, `S3_*`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `LOG_LEVEL`.
* Environments: `local` (Compose), `test` (CI services), `staging`, `production`.

## 10. Deployment topology (reference)

Container images for `web`, `api`, `worker` (multi-stage, non-root, distroless/alpine). Migrations run as a one-off job (`prisma migrate deploy`) before rolling out `api`/`worker`. API and worker scale horizontally; repeatable BullMQ jobs are safe with multiple workers (BullMQ dedupes repeatables). Postgres with PITR backups; Redis with AOF persistence (queues).

## 11. Key decisions index

| ADR | Decision |
|---|---|
| 0001 | Modular monolith |
| 0002 | pnpm workspaces + Turborepo |
| 0003 | Tenant context via URL path `/orgs/:orgId` |
| 0004 | Better Auth for identity; NexusCore owns tenancy (BA org plugin disabled) |
| 0005 | RBAC with scoped roles, direct overrides, explicit deny precedence |
| 0006 | Provider-independent payments; app-managed subscriptions |
| 0007 | Plugin model: first-party, in-process, manifest-driven |
| 0008 | PostgreSQL + Prisma, UUIDv7 keys, BigInt minor-unit money |
| 0009 | Zod contracts package as single source of truth |
| 0010 | Domain events + transactional outbox + BullMQ |
| 0011 | Application-level tenant isolation now, Postgres RLS as hardening |
