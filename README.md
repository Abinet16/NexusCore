# NexusCore — Enterprise SaaS Foundation

NexusCore is a reusable, multi-tenant SaaS platform foundation. It provides authentication and sessions, organizations and memberships, invitations, fine-grained RBAC, subscription plans and entitlements, provider-independent payments (Stripe, Chapa, ArifPay), invoicing, audit logs, settings, notifications and a manifest-driven module system — so business applications (school, restaurant/hotel, ERP, HR, project management, …) are built as modules instead of re-implementing the core.

> **Status:** Phases 1–12 implemented (core, billing, module platform with two reference modules, admin area, hardening, deployment and operations references). Details and known gaps: [docs/PROGRESS.md](docs/PROGRESS.md).

**New here?** Start with the [developer guide](docs/guides/DEVELOPER-GUIDE.md). Building a module: [BUILDING-A-MODULE](docs/guides/BUILDING-A-MODULE.md). Running an installation: [operator guide](docs/guides/OPERATOR-GUIDE.md).

## Architecture at a glance

| Deployable | Role |
|---|---|
| `apps/web` | Next.js frontend (org dashboard + platform admin), same-origin proxy for `/api/*` |
| `apps/core-api` | NestJS: identity (Better Auth), organizations, memberships, invitations, RBAC, audit, settings, notifications, module registry/installations, plugin hosting |
| `apps/billing-service` | NestJS: plans, subscriptions, entitlements, usage, payments (Stripe/Chapa/ArifPay), invoices, webhooks |
| `apps/worker` | NestJS + BullMQ: outbox relays, event consumers, renewals, dunning, reconciliation, emails |

One PostgreSQL instance with schemas `core` and `billing` (separate Prisma 6 projects), Redis for cache/queues, internal REST with signed service tokens, transactional outbox events. Details: [ARCHITECTURE](docs/ARCHITECTURE.md).

## Stack

Next.js (App Router) · React · TypeScript · Ant Design · Tailwind CSS · TanStack Query · Zustand — NestJS · Prisma 6 · PostgreSQL · Redis · BullMQ — Better Auth — Docker · GitHub Actions · Jest · Supertest · Playwright · OpenTelemetry.

## Repository layout

```
apps/{web, core-api, billing-service, worker}
packages/{contracts, db-core, db-billing, service-kit, plugin-sdk, ui, observability, config}
plugins/{project-management, reporting}     (reference modules)
infra/{docker, compose, otel, postgres-init}
scripts/  e2e/  .github/workflows/  docs/
```

## Quickstart

Prerequisites: Node 22 (`.nvmrc`), pnpm 11 (`corepack enable`), Docker with Compose v2.

### Development (apps on the host, infrastructure in Docker)

```bash
cp .env.example .env                       # dev placeholders; change ports if they clash locally
for f in apps/*/.env.example packages/*/.env.example; do cp "$f" "${f%.example}"; done
cp apps/web/.env.example apps/web/.env.local
pnpm install
pnpm infra:up                              # postgres (schemas + roles), redis, mailpit
pnpm build                                 # also generates both Prisma clients
pnpm db:migrate:core && pnpm db:migrate:billing   # as the migrator roles
pnpm db:seed                               # as the runtime roles
pnpm keys:generate                         # dev Ed25519 service keys → apps/*/.env.local (git-ignored)
pnpm dev                                   # web :3000, core-api :4000/:4100, billing :4300/:4200, worker :4400
```

Optional tracing: `docker compose --profile observability up -d` (Jaeger UI on :16686).

Checks: `pnpm lint && pnpm typecheck && pnpm test`; with infra up: `pnpm test:int` (do not run a dev
worker at the same time) and `pnpm test:e2e:internal`.

### Full stack in Docker (`docker compose up`)

```bash
cp .env.example .env                       # set NEXUS_WEB_PORT etc. if 3000/4000/4300 are taken
pnpm install && pnpm --filter @nexuscore/contracts build && pnpm keys:generate
docker compose up -d --build --wait        # infra → migrate-core/-billing (one-shot) → apps (healthy)
scripts/m0-verify.sh                       # M0 checks: health, rewrites, signed pings, events, isolation
docker compose down                        # add -v to drop the database/redis volumes
```

* Images: `infra/docker/{core-api,billing-service,worker,web,migrate}.Dockerfile` (multi-stage, `pnpm deploy`,
  non-root `node` user, healthchecks). The web image bakes its rewrite targets (`CORE_API_URL`,
  `BILLING_API_URL`, `NEXT_PUBLIC_APP_URL`) at **build** time — rebuild after changing them.
* Networks: `edge` (web, public API ports) and `internal` (DB, Redis, worker, internal API listeners).
  Internal ports 4100/4200 bind to the `internal` network only and are never published.
* Service keys are mounted read-only from the git-ignored `apps/<svc>/.env.local`; nothing secret is
  baked into an image. The full stack shares the dev Postgres/Redis volumes of the same Compose project.

CI (`.github/workflows/ci.yml`): format, lint, typecheck, unit tests, build, migrations + drift check +
seed + integration tests on Postgres/Redis service containers, internal e2e, gitleaks, pnpm audit,
osv-scanner, Docker builds of every image and Trivy scans.

## Documentation

| Document | Purpose |
|---|---|
| [PRD](docs/PRD.md) | Requirements, MVP scope, risks, decisions |
| [Architecture](docs/ARCHITECTURE.md) | Services, monorepo, module structure, inter-service communication, sagas, failure modes |
| [Database](docs/DATABASE.md) · [ERD](docs/ERD.md) | Schemas `core` and `billing`, constraints, transactions |
| [API contracts](docs/API-CONTRACTS.md) | Public REST + internal service APIs |
| [Multi-tenancy](docs/MULTI-TENANCY.md) | Tenant context and isolation (incl. across services) |
| [Authorization](docs/AUTHORIZATION.md) | Better Auth, RBAC, permission resolution, billing-side resolution |
| [Billing](docs/BILLING.md) | Subscriptions, payments, invoicing, entitlements |
| [Plugin architecture](docs/PLUGIN-ARCHITECTURE.md) | Module manifest and lifecycle |
| [Security](docs/SECURITY.md) | Threat model and controls |
| [Roadmap](docs/DEVELOPMENT-ROADMAP.md) | Backlog, ownership, milestones, Week 1 plan |
| [ADRs](docs/ADRs/) | Architecture decision records (0001–0015) |
| [Developer guide](docs/guides/DEVELOPER-GUIDE.md) | Setup, daily commands, rules, troubleshooting |
| [Building a module](docs/guides/BUILDING-A-MODULE.md) | Step-by-step module tutorial |
| [Operator guide](docs/guides/OPERATOR-GUIDE.md) | Running an installation as platform admin |
| [API reference](docs/api/) | Generated OpenAPI documents (`pnpm docs:openapi`) |
| [Deployment](docs/DEPLOYMENT.md) · [Operations](docs/OPERATIONS.md) | Production references, backups, monitoring |
| [Progress](docs/PROGRESS.md) | Phase tracking |
