# NexusCore — Enterprise SaaS Foundation

NexusCore is a reusable, multi-tenant SaaS platform foundation. It provides authentication and sessions, organizations and memberships, invitations, fine-grained RBAC, subscription plans and entitlements, provider-independent payments (Stripe, Chapa, ArifPay), invoicing, audit logs, settings, notifications and a manifest-driven module system — so business applications (school, restaurant/hotel, ERP, HR, project management, …) are built as modules instead of re-implementing the core.

> **Status:** Phase 1 (architecture) complete — revision 2 (three backend services) awaiting review. No application code yet. See [docs/PROGRESS.md](docs/PROGRESS.md).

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

## Repository layout (planned)

```
apps/{web, core-api, billing-service, worker}
packages/{contracts, db-core, db-billing, service-kit, plugin-sdk, ui, observability, config}
plugins/{project-management, reporting-analytics}
infra/{docker, compose, otel, postgres-init}
docs/
```

Present today: `docs/`, `packages/contracts/`, `packages/db-core/prisma/schema.prisma`, `packages/db-billing/prisma/schema.prisma`.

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
| [Progress](docs/PROGRESS.md) | Phase tracking |
