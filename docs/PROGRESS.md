# NexusCore — Development Progress

Last updated: 2026-12-05 · Maintained by: Master Orchestrator

## Phase status

| # | Phase | Status | Notes |
|---|---|---|---|
| 1 | Product requirements & architecture | **Complete — pending user approval** | All Phase 1 deliverables written (see below) |
| 2 | Monorepo & infrastructure foundation | Not started (blocked on Phase 1 approval) | Week 1 plan in DEVELOPMENT-ROADMAP §4 |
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
| Product requirements, MVP scope, risks, open questions | `docs/PRD.md` |
| System architecture, monorepo, NestJS & Next.js structure | `docs/ARCHITECTURE.md` |
| Database design | `docs/DATABASE.md` |
| ERD (Mermaid) | `docs/ERD.md` |
| Authoritative Prisma schema | `packages/database/prisma/schema.prisma` |
| API contracts | `docs/API-CONTRACTS.md` |
| Multi-tenancy | `docs/MULTI-TENANCY.md` |
| Authentication & authorization | `docs/AUTHORIZATION.md` |
| Billing, subscriptions, payments, entitlements | `docs/BILLING.md` |
| Plugin architecture | `docs/PLUGIN-ARCHITECTURE.md` |
| Security | `docs/SECURITY.md` |
| Roadmap, backlog, ownership, milestones, Week 1 plan | `docs/DEVELOPMENT-ROADMAP.md` |
| ADRs 0001–0011 | `docs/ADRs/` |
| Shared TypeScript contracts (types/constants) | `packages/contracts/src/` |

Diagrams: system context, module layers, request lifecycle (ARCHITECTURE); tenant isolation (MULTI-TENANCY); permission resolution (AUTHORIZATION); subscription lifecycle, billing domain, checkout sequence (BILLING); installation lifecycle, install workflow (PLUGIN-ARCHITECTURE); trust boundaries (SECURITY); ERDs (ERD).

## Verification actually performed (Phase 1)

| Check | Tool | Result |
|---|---|---|
| Prisma schema validity | Cached Prisma CLI **7.8.0** on a scratch copy with the datasource `url` line removed (Prisma 7 moves it to `prisma.config.ts`). `npx prisma@6` could not be downloaded (npm network timeouts) | **Valid** (re-run after adding `Invoice.metadata`) |
| Contracts typecheck | Cached TypeScript **7.0.2** `tsc --noEmit -p packages/contracts/tsconfig.json` (strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) | **Pass** (exit 0) |
| Migrations | — | Not run (Phase 2) |
| Tests | — | None exist yet |

## Database changes
- Initial authoritative schema created (not migrated). `Invoice.metadata Json?` added during batch 2 review (accepted).

## Open questions requiring user decision
See PRD §7 (Q1–Q10). Highest priority before Phase 2:
1. **Prisma major version**: Prisma 6 (current schema syntax) vs Prisma 7 (`prisma.config.ts`, datasource URL moved out of schema). Architect recommends Prisma 6.x for Week 1 stability with a planned upgrade, unless the user prefers starting on 7.
2. Supported currencies per provider (default: Stripe USD; Chapa/ArifPay ETB).
3. Tax regime (default: single platform rate, 0%).
4. Grace/suspension periods (default 7 / 30 days).
5. Hosting target (default: containers + Compose reference).

## Blockers
- Phase 2 blocked on user approval of Phase 1 architecture.
- npm registry access was unreliable in the agent environment (affects Week 1 installs).

## Technical debt / deferred
- Postgres RLS (Phase 11), Prisma multi-file schema for modules, third-party out-of-process modules, ABAC conditions — all documented as Post-MVP/hardening.
