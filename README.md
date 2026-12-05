# NexusCore — Enterprise SaaS Foundation

NexusCore is a reusable, multi-tenant SaaS platform foundation. It provides authentication and sessions, organizations and memberships, invitations, fine-grained RBAC, subscription plans and entitlements, provider-independent payments (Stripe, Chapa, ArifPay), invoicing, audit logs, settings, notifications and a manifest-driven module system — so business applications (school, restaurant/hotel, ERP, HR, project management, …) are built as modules instead of re-implementing the core.

> **Status:** Phase 1 (architecture) complete, pending approval. No application code yet. See [docs/PROGRESS.md](docs/PROGRESS.md).

## Stack

Next.js (App Router) · React · TypeScript · Ant Design · Tailwind CSS · TanStack Query · Zustand — NestJS · Prisma · PostgreSQL · Redis · BullMQ — Better Auth — Docker · GitHub Actions · Jest · Supertest · Playwright · OpenTelemetry.

## Planned repository layout

```
apps/web        Next.js frontend + platform admin
apps/api        NestJS modular monolith (REST /api/v1, Better Auth /api/auth)
apps/worker     BullMQ background worker
packages/       contracts · database (Prisma) · plugin-sdk · ui · observability · config
plugins/        first-party business modules (project-management, reporting-analytics)
infra/          Docker, Compose, OpenTelemetry collector
docs/           architecture & decisions
```

Present today: `docs/`, `packages/database/prisma/schema.prisma`, `packages/contracts/`.

## Documentation

| Document | Purpose |
|---|---|
| [PRD](docs/PRD.md) | Requirements, MVP scope, risks, open questions |
| [Architecture](docs/ARCHITECTURE.md) | System, monorepo, NestJS modules, Next.js structure, request lifecycle |
| [Database](docs/DATABASE.md) · [ERD](docs/ERD.md) | Data model, constraints, transactions |
| [API contracts](docs/API-CONTRACTS.md) | REST conventions and endpoint catalog |
| [Multi-tenancy](docs/MULTI-TENANCY.md) | Tenant context and isolation |
| [Authorization](docs/AUTHORIZATION.md) | Better Auth, RBAC, permission resolution |
| [Billing](docs/BILLING.md) | Subscriptions, payments, invoicing, entitlements |
| [Plugin architecture](docs/PLUGIN-ARCHITECTURE.md) | Module manifest and lifecycle |
| [Security](docs/SECURITY.md) | Threat model and controls |
| [Roadmap](docs/DEVELOPMENT-ROADMAP.md) | Backlog, ownership, milestones, Week 1 plan |
| [ADRs](docs/ADRs/) | Architecture decision records |
| [Progress](docs/PROGRESS.md) | Phase tracking |
