# NexusCore — Development Roadmap & Implementation Backlog

Status: **Draft for review (Phase 1)** · Owner: Master Orchestrator (prepared by System Architect)

Agents: **ARCH** System Architect · **BE** Backend · **AUTH** Authentication & RBAC · **BILL** Billing & Subscription · **PLUG** Plugin & Integration · **FE** Frontend · **QA** QA, Security & DevOps · **ORCH** Orchestrator.

Rules: one shared-file owner at a time (`schema.prisma` → ARCH approves; `packages/contracts` → ARCH approves; root `package.json`/CI → QA with ORCH approval). A backlog item is done only when it meets the Master Orchestrator completion requirements (backend + frontend where applicable, migrations, authz, validation, tests executed, docs).

---

## 1. Phase overview & dependencies

```mermaid
flowchart LR
  P1[P1 Architecture ✔] --> P2[P2 Monorepo & infra]
  P2 --> P3[P3 Auth & tenancy]
  P3 --> P4[P4 Membership & authorization]
  P4 --> P5[P5 Subscriptions & entitlements]
  P5 --> P6[P6 Payments & invoicing]
  P4 --> P7[P7 Audit, settings, notifications]
  P5 --> P8[P8 Plugin infrastructure]
  P7 --> P8
  P3 --> P9[P9 Frontend dashboard & admin]
  P4 --> P9
  P6 --> P9
  P8 --> P9
  P8 --> P10[P10 Example modules]
  P9 --> P10
  P10 --> P11[P11 Security & QA hardening]
  P11 --> P12[P12 Deployment & docs]
```

Notes: AuditLogsModule's `AuditService.record()` and minimal NotificationsModule (email via worker) are pulled forward into P3 because auth/invitations need them; the full P7 scope (viewer, settings registry UI, preferences) stays in P7. Frontend work starts in P3 in parallel for each completed backend slice (vertical slices), with P9 as consolidation.

## 2. Backlog by phase

### Phase 2 — Monorepo & infrastructure foundation
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P2-1 | pnpm workspace + Turborepo + root scripts, `.nvmrc` (Node 22 LTS), `.editorconfig` | QA | P1 approval |
| P2-2 | `@nexuscore/config`: tsconfig bases (strict), ESLint flat config incl. boundary rules, Prettier, Jest presets | QA | P2-1 |
| P2-3 | `@nexuscore/contracts` build (tsup), wire Zod schemas next to existing types | ARCH→BE | P2-2 |
| P2-4 | `@nexuscore/database`: Prisma client factory, initial migration incl. raw SQL (DATABASE §9), seed skeleton, tenant extension skeleton + tests | BE (ARCH review) | P2-2 |
| P2-5 | `@nexuscore/observability`: pino logger, OTel bootstrap | BE | P2-2 |
| P2-6 | `apps/api` NestJS skeleton: Config, Core (CLS, error filter, envelope, requestId), Database, Health modules | BE | P2-3..5 |
| P2-7 | `apps/worker` skeleton: BullMQ connection, outbox relay stub, health port | BE | P2-6 |
| P2-8 | `apps/web` Next.js skeleton: AntD + Tailwind, TanStack Query provider, api-client, `/api` rewrite | FE | P2-3 |
| P2-9 | Docker Compose: postgres 16, redis 7, mailpit, minio, otel-collector + jaeger; Dockerfiles for api/worker/web | QA | P2-6..8 |
| P2-10 | GitHub Actions: lint, typecheck, unit, integration (services), build, gitleaks, dependency scan, Trivy | QA | P2-9 |

### Phase 3 — Authentication & multi-tenancy
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P3-1 | Better Auth integration in AuthModule (config per AUTHORIZATION §1.2), mount `/api/auth/*`, SessionGuard, `@Public` | AUTH | P2 |
| P3-2 | Email delivery: `Mailer` port, SMTP adapter, worker `notification.deliver-email`, templates (verify, reset, invite) | BE | P2-7 |
| P3-3 | AuditLogsModule core: `AuditService.record()` + append-only trigger tested | BE | P2-4 |
| P3-4 | UsersModule: `/me`, profile update, platform-role field, disable user | AUTH | P3-1 |
| P3-5 | OrganizationsModule: create org (owner membership tx), get/update, slug rules, TenantContextGuard, `/me/organizations` | BE | P3-1 |
| P3-6 | Tenant Prisma extension complete + repository base class + lint rule | BE (ARCH review) | P2-4 |
| P3-7 | Cross-tenant matrix test harness (generated from router) | QA | P3-5 |
| P3-8 | Web: login, register, verify email, forgot/reset password, org picker/create, workspace layout shell | FE | P3-1, P3-5 |

### Phase 4 — Membership & authorization
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P4-1 | Permission catalog seed + system roles + grants | AUTH | P3 |
| P4-2 | AuthorizationService resolver (pure) + compiled-set cache + `authz_version` bumps | AUTH | P4-1 |
| P4-3 | PermissionsGuard, decorators, boot-time route check | AUTH | P4-2 |
| P4-4 | MembershipsModule: list/detail/suspend/reactivate/remove/leave, last-owner rules | AUTH | P4-3 |
| P4-5 | InvitationsModule: create/resend/revoke/accept/decline, token security, expiry job | AUTH | P4-3, P3-2 |
| P4-6 | RolesModule & PermissionsModule: custom roles, assignments (scoped), overrides, anti-escalation | AUTH | P4-3 |
| P4-7 | `/orgs/:orgId/context` (permissions part) + effective-permissions explain endpoint | AUTH | P4-2 |
| P4-8 | Web: members, invitations, roles, permission matrix, invitation acceptance page, PermissionGate | FE | P4-4..7 |
| P4-9 | Security tests #2–#6 (SECURITY §4) | QA | P4-4..6 |

### Phase 5 — Subscription & entitlement engine
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P5-1 | Plans/prices/features/plan entitlements seed + admin CRUD services | BILL | P4 |
| P5-2 | SubscriptionStateMachine (pure) + SubscriptionsService transitions + events | BILL | P5-1 |
| P5-3 | EntitlementsService + EntitlementsPort binding + EntitlementGuard + `entitlements_version` cache | BILL | P5-1 |
| P5-4 | Limit enforcement hooks: `limit.members` in invitations/memberships (advisory lock) | BILL + AUTH | P5-3 |
| P5-5 | UsageModule: consume, Redis counters, flush job, usage endpoints, `meter.api_requests` interceptor | BILL | P5-3 |
| P5-6 | Trials, cancel/resume, fallback plan, lifecycle scan jobs (trial expiry, grace, suspension) | BILL | P5-2 |
| P5-7 | Web: pricing page, subscription overview, plan change UI (no payment yet), usage view | FE | P5-2..5 |
| P5-8 | Security test #8 (subscription bypass) | QA | P5-4 |

### Phase 6 — Payments & invoicing
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P6-1 | InvoicesModule: drafts, finalisation, numbering, totals, tax, PDF job | BILL | P5 |
| P6-2 | PaymentsModule core: Payment attempts, `applyResult`, provider registry, idempotency interceptor | BILL | P6-1 |
| P6-3 | Webhook ingestion + processor + admin retry | BILL | P6-2 |
| P6-4 | Stripe adapter (checkout, saved methods, off-session, refunds, webhooks) | BILL | P6-2 |
| P6-5 | Chapa adapter | BILL | P6-2 |
| P6-6 | ArifPay adapter | BILL | P6-2 |
| P6-7 | CheckoutService flows: new subscription, invoice pay, upgrade proration, downgrade scheduling | BILL | P6-2, P5-2 |
| P6-8 | Renewals + collection + reconciliation jobs | BILL | P6-4..7 |
| P6-9 | Web: checkout redirect & return page, invoices list/detail/PDF, payment methods, billing profile | FE | P6-1..7 |
| P6-10 | Security test #7 (duplicate webhooks) + provider timeout/reconciliation tests | QA | P6-3, P6-8 |

### Phase 7 — Audit logs, settings, notifications
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P7-1 | Audit log query API (cursor, filters) + export job (`flag.audit_export`) | BE | P3-3, P5-3 |
| P7-2 | SettingsModule: registry, org/user/platform settings APIs | BE | P4 |
| P7-3 | NotificationsModule: in-app list/read, preferences, delivery tracking; event → notification mapping | BE | P3-2 |
| P7-4 | Web: audit log viewer, org settings, personal settings & sessions, notifications center | FE | P7-1..3 |

### Phase 8 — Plugin & module infrastructure
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P8-1 | `@nexuscore/plugin-sdk`: manifest Zod validator, `defineManifest/defineServerModule/defineWebModule`, SDK service tokens | PLUG (ARCH review) | P4, P5 |
| P8-2 | ModulesRegistryModule: sync from bundled manifests, permission/feature upserts | PLUG | P8-1 |
| P8-3 | ModuleInstallationsModule: install/activate/deactivate/uninstall/configure, lifecycle jobs, entitlement-loss handler | PLUG | P8-2 |
| P8-4 | Module route host (`/m/:moduleKey`), ModuleActiveGuard, navigation composition in `/context` | PLUG | P8-3 |
| P8-5 | Web: marketplace, installed modules, config auto-form, module route host, dynamic nav | FE | P8-3, P8-4 |
| P8-6 | Security test #9 | QA | P8-3 |

### Phase 9 — Frontend dashboard & platform admin
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P9-1 | Overview dashboard + widgets slot | FE | P8 |
| P9-2 | Platform admin area: organizations, users, plans, subscriptions, payments, modules, settings, activity | FE + BE (admin controllers) | P6, P7, P8 |
| P9-3 | Accessibility & responsive pass, empty/loading/error states | FE | P9-1 |
| P9-4 | Playwright critical flows (signup→org→invite→accept, checkout sandbox, module install) | QA + FE | P9-2 |

### Phase 10 — Example business modules
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P10-1 | Project Management module (schema section `pm_`, APIs, scoped roles, `limit.projects`, UI) | PLUG | P8, P9 |
| P10-2 | Reporting & Analytics module (dashboards, `flag.advanced_reporting`, UI) | PLUG | P8, P9 |

### Phase 11 — Security & quality assurance
| ID | Item | Owner |
|---|---|---|
| P11-1 | Complete SECURITY §4 test matrix, pen-test style review, dependency/container scans clean | QA |
| P11-2 | Postgres RLS defence-in-depth (MULTI-TENANCY §8) | BE + ARCH |
| P11-3 | Load test (p95 targets), authz cache hit ratio verification | QA |
| P11-4 | 2FA for platform roles, breached-password check | AUTH |

### Phase 12 — Deployment & documentation
| ID | Item | Owner |
|---|---|---|
| P12-1 | Production compose/k8s reference, migration job, secrets guidance | QA |
| P12-2 | Backup/restore runbook + restore drill, monitoring dashboards & alerts | QA |
| P12-3 | Developer guide: building a module, API reference publish, operator guide | ARCH + PLUG |
| P12-4 | Release readiness report | QA + ORCH |

## 3. Integration milestones

| Milestone | Definition of done (verified end to end) | Target |
|---|---|---|
| **M0 Foundation** | `pnpm i && docker compose up && pnpm dev` runs web/api/worker; health green; CI green on empty apps; initial migration applies | end of Week 1 |
| **M1 Identity & tenancy** | Sign up → verify email → create org → see workspace; cross-tenant harness passing on existing routes | Week 3 |
| **M2 Team & RBAC** | Invite → accept → assign roles/overrides → permission-gated UI and API; security tests #2–#6 green | Week 5 |
| **M3 Monetisation** | Trial → checkout (Stripe test + Chapa/ArifPay sandbox) → active → renewal → past_due → suspended paths; entitlements enforced; #7, #8 green | Week 8 |
| **M4 Platform services** | Audit viewer, settings, notifications (in-app + email) working across features | Week 9 |
| **M5 Extensibility** | Marketplace install of a module with entitlement + permission + navigation; #9 green | Week 11 |
| **M6 Product complete** | Admin area + two demo modules + Playwright critical flows green | Week 13 |
| **M7 Release candidate** | SECURITY §4 all green, load targets met, deployment & backup docs, release report | Week 15 |

## 4. Week 1 plan (Phase 2 — monorepo & infrastructure)

Goal: reach **M0**. No business modules. Only after the user approves Phase 1.

| Day | Tasks | Owner | Output / acceptance |
|---|---|---|---|
| 1 | P2-1 workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`, `plugins/*`), `turbo.json` pipelines, root scripts (`dev`, `build`, `lint`, `typecheck`, `test`, `test:int`, `db:*`), Node 22, `.gitignore`, `.env.example` | QA | `pnpm install` and `pnpm turbo run lint` succeed on empty packages |
| 1 | P2-2 `@nexuscore/config` (tsconfig base/strict, node/next/nest variants, ESLint flat configs with import boundaries, Prettier, Jest preset) | QA | All packages extend shared configs |
| 2 | P2-3 `@nexuscore/contracts` packaging (existing types compile with `tsc --noEmit`, add zod dependency, tsup build) | BE (ARCH review) | `pnpm --filter @nexuscore/contracts build` |
| 2 | P2-4 `@nexuscore/database`: move/keep `schema.prisma`, `prisma migrate dev --create-only` for `init`, append DATABASE §9 raw SQL, client factory export, seed skeleton (permissions, system roles, features, plans) | BE (ARCH review) | Migration applies on clean Postgres in Compose; `prisma migrate diff` clean; seed idempotent (run twice) |
| 2 | P2-9 (part) Compose services: postgres, redis, mailpit, minio, otel-collector, jaeger with health checks | QA | `docker compose up -d` healthy |
| 3 | P2-5 observability package; P2-6 `apps/api`: ConfigModule (Zod env), CoreModule (CLS, requestId, error filter + envelope, BigInt serializer), DatabaseModule, HealthModule, Swagger at `/api/docs` | BE | `GET /health/ready` checks DB+Redis; error envelope unit tests |
| 4 | P2-7 `apps/worker`: Nest application context, BullMQ connection, queue registry constants, outbox relay job (no-op dispatch) with test, health port | BE | Worker starts, processes a test job; integration test against Compose Redis |
| 4 | P2-8 `apps/web`: Next.js App Router, AntD + Tailwind setup (AntD theme tokens in `@nexuscore/ui`), TanStack Query provider, `api-client` with envelope/error typing, `/api` rewrite, placeholder landing | FE | `pnpm dev` serves web; web calls `/api/health/ready` via rewrite |
| 5 | P2-9 Dockerfiles (multi-stage, non-root) for api/worker/web; P2-10 GitHub Actions (lint, typecheck, unit, integration with services, build, gitleaks, osv-scanner, Trivy on images) | QA | CI green on PR; images build |
| 5 | Week review: ARCH verifies boundaries/lint rules, migration matches schema; ORCH updates PROGRESS.md | ARCH, ORCH | M0 sign-off with actual command outputs recorded |

Week 1 risks: Prisma 6 vs 7 choice (schema uses `url` in datasource → Prisma 6 line; Prisma 7 requires `prisma.config.ts`) — decide on Day 2 (see PROGRESS open questions); network/npm reliability in the dev environment.
