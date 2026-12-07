# NexusCore — Development Progress

Last updated: 2026-12-07 · Maintained by: Master Orchestrator

## Phase status

| # | Phase | Status | Notes |
|---|---|---|---|
| 1 | Product requirements & architecture | **Complete — Revision 2 (three services) awaiting orchestrator review** | User reviewed revision 1 on 2026-12-07 and requested ≤ 3 backend services + Prisma 6; revision 2 applies this |
| 2 | Monorepo & infrastructure foundation | Not started | Week 1 plan: DEVELOPMENT-ROADMAP §4 |
| 3 | Authentication & multi-tenancy | Not started | |
| 4 | Membership & authorization | Not started | |
| 5 | Subscription & entitlement engine | Not started | |
| 6 | Payment integrations & invoicing | Not started | |
| 7 | Audit logs, settings & notifications | Not started | |
| 8 | Plugin & module infrastructure | Not started | |
| 9 | Frontend dashboard & administration | Not started | |
| 10 | Example business modules | Not started | |
| 11 | Security & quality assurance | Not started | |
| 12 | Deployment & documentation | Not started | |

## Phase 1 deliverables

| Deliverable | Path |
|---|---|
| Requirements, MVP scope, risks, **decisions** | `docs/PRD.md` |
| Architecture (3 services, monorepo, NestJS & Next.js structure, inter-service comms, sagas, failure modes, Compose topology) | `docs/ARCHITECTURE.md` |
| Database design (schemas `core` / `billing`) | `docs/DATABASE.md` |
| ERDs (Mermaid) | `docs/ERD.md` |
| Prisma 6 schema — core | `packages/db-core/prisma/schema.prisma` |
| Prisma 6 schema — billing | `packages/db-billing/prisma/schema.prisma` |
| API contracts (public + internal) | `docs/API-CONTRACTS.md` |
| Multi-tenancy | `docs/MULTI-TENANCY.md` |
| Authentication & authorization | `docs/AUTHORIZATION.md` |
| Billing | `docs/BILLING.md` |
| Plugin architecture | `docs/PLUGIN-ARCHITECTURE.md` |
| Security | `docs/SECURITY.md` |
| Roadmap, backlog, ownership, milestones, Week 1 | `docs/DEVELOPMENT-ROADMAP.md` |
| ADRs 0001–0015 (0001 superseded by 0012) | `docs/ADRs/` |
| Shared contracts (types/constants, incl. internal APIs, events, Redis keys) | `packages/contracts/src/` |

## Decisions recorded (user, 2026-12-07)

* **≤ 3 backend services**: core-api, billing-service, worker (ADR-0012); one Postgres instance with schemas `core` and `billing`, separate Prisma projects and DB roles, no cross-service FKs (ADR-0013); internal REST with Ed25519 service tokens, mTLS-ready (ADR-0014); outbox/inbox events and choreographed sagas (ADR-0015).
* **Prisma 6.**
* Defaults adopted: Stripe USD; Chapa & ArifPay ETB; platform tax 0 % (configurable); grace 7 days / suspension 30 days; audit retention 400 days; SMTP email; no admin impersonation; API keys post-MVP; org deletion blocked with unpaid invoices; container + Docker Compose hosting. (PRD §7)

## Verification actually performed

| Check | Tool | Result |
|---|---|---|
| `packages/db-core/prisma/schema.prisma` validity | Cached Prisma CLI **7.8.0** (no network; `npx prisma@6` unavailable) on a scratch copy with the datasource `url` line removed (Prisma 7 requires URLs in `prisma.config.ts`) | **Valid** |
| `packages/db-billing/prisma/schema.prisma` validity | same method | **Valid** |
| Contracts typecheck (incl. new internal/events files) | Cached TypeScript **7.0.2**, `tsc --noEmit -p packages/contracts/tsconfig.json` (strict) | **Pass** (exit 0) |
| Validation with Prisma 6 itself | — | **Not run** (npm registry unreachable); first Phase 2 task re-validates with the pinned Prisma 6 |
| Migrations / tests | — | Not applicable yet |

## Database changes

* Revision 2: single `packages/database` schema **removed** and split into `db-core` (28 models) and `db-billing` (22 models). New: `billing_accounts` (replaces `billing_profiles`; holds authoritative `entitlements_version`, org mirrors, `trial_used_at`), `billing_settings`, `inbox_events` (both), `outbox_events.traceparent` (both); `features.module_id` → `features.module_key`; `core.organizations.entitlements_version` is now a mirror. No migrations exist yet.

## Open items for the orchestrator/user

1. Confirm revision 2 (three-service split as specified; no deviations from the requested split were needed).
2. Re-validate both schemas with Prisma 6 when the registry is reachable (Week 1, Day 2).

## Blockers

* Phase 2 waits for approval of revision 2.
* npm registry access unreliable in the agent environment.
