# ADR-0012: Three backend services (core-api, billing-service, worker)

- Status: Accepted (user decision, 2026-12-07) · Supersedes: [ADR-0001](./0001-modular-monolith.md)
- Deciders: User, System Architect, Orchestrator

## Context
The user requested separate services, **at most three** backend services (the Next.js web app is the frontend and is not counted). Billing is the domain with the most distinct lifecycle, external integrations (Stripe/Chapa/ArifPay), compliance sensitivity and scaling/deploy cadence; identity, tenancy, authorization, audit, settings, notifications and modules are tightly coupled through authorization and tenant context.

## Decision
| Service | Runtime | Owns |
|---|---|---|
| **core-api** | NestJS HTTP | Better Auth identity & sessions, users, organizations, memberships, invitations, roles/permissions/authorization, audit logs, settings, notifications API, module registry & installations, plugin hosting |
| **billing-service** | NestJS HTTP | plans/prices/features, subscriptions, entitlements, usage, payments + provider adapters, invoices, payment webhooks, billing settings |
| **worker** | NestJS standalone + BullMQ | all asynchronous work for both domains: outbox relay, event consumers, renewals, dunning, reconciliation, invoice PDFs, email/notification delivery, scans |

Within core-api the modular-monolith rules of ADR-0001 still apply (layered NestJS modules, table ownership, boundary lint). The worker is a *job host*, not a domain owner: it runs each domain's job code from that domain's library (`@nexuscore/core-api/domain`, `@nexuscore/billing-service/domain`) with that domain's DB role, so data ownership is preserved.

Communication: synchronous internal REST (`/internal/v1/*`, service tokens — ADR-0014) for queries that need an immediate answer (session/permission resolution for billing, entitlement snapshots for core); asynchronous domain events via transactional outbox → BullMQ (ADR-0015) for everything else.

## Why not other splits
- Splitting identity/authorization from tenancy/modules would put a synchronous authz hop on every request of the core domain — rejected.
- A separate notifications or modules service would exceed the 3-service cap and has little independent value now.
- Merging the worker into each service (two workers) would also exceed the cap.

## Consequences
+ Billing can be deployed, scaled, secured (PCI-adjacent secrets only there) and fail independently; core keeps working when billing is down (degraded entitlements — ARCHITECTURE §6).
+ Clear data ownership: Postgres schemas `core` and `billing` (ADR-0013).
− Cross-service consistency requires sagas, outbox/inbox and reconciliation (ADR-0015).
− Billing endpoints need a session/permission resolution call to core-api (cached; ADR-0014).
− More operational surface (3 deployables + web), distributed tracing becomes mandatory.
