# NexusCore — Development Roadmap & Implementation Backlog

Status: **Revision 2 — three services (2026-12-07)** · Owner: Master Orchestrator (prepared by System Architect)

Agents: **ARCH** System Architect · **BE** Backend · **AUTH** Authentication & RBAC · **BILL** Billing & Subscription · **PLUG** Plugin & Integration · **FE** Frontend · **QA** QA, Security & DevOps · **ORCH** Orchestrator.

Service ownership: **core-api** → BE (platform modules), AUTH (identity/RBAC), PLUG (modules); **billing-service** → BILL; **worker** → BE (infra, relays) with each domain agent owning its own processors/consumers.

Rules: one shared-file owner at a time (`packages/db-core/prisma/schema.prisma`, `packages/db-billing/prisma/schema.prisma` → ARCH approves; `packages/contracts` → ARCH approves; root `package.json`/CI → QA with ORCH approval). A backlog item is done only when it meets the Master Orchestrator completion requirements (backend + frontend where applicable, migrations, authz, validation, tests executed, docs).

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

Notes: billing-service work (P5/P6) starts once core-api exposes `/internal/v1/authz/resolve` (P4-10) and the event pipeline (P2-11) exists. AuditLogsModule's `AuditService.record()` and minimal NotificationsModule (email via worker) are pulled forward into P3 because auth/invitations need them; the full P7 scope (viewer, settings registry UI, preferences) stays in P7. Frontend work starts in P3 in parallel for each completed backend slice (vertical slices), with P9 as consolidation.

## 2. Backlog by phase

### Phase 2 — Monorepo & infrastructure foundation
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P2-1 | pnpm workspace + Turborepo + root scripts, Node 22 LTS, `.editorconfig`, `.env.example` per service | QA | P1 approval |
| P2-2 | `@nexuscore/config`: tsconfig bases (strict), ESLint flat config incl. boundary rules (core ⟂ billing), Prettier, Jest presets | QA | P2-1 |
| P2-3 | `@nexuscore/contracts` build (tsup) + Zod schemas next to existing types | ARCH→BE | P2-2 |
| P2-4 | `@nexuscore/db-core` and `@nexuscore/db-billing`: Prisma 6, custom client outputs, initial migrations incl. raw SQL (DATABASE §9), seeds, tenant extension skeleton + tests | BE (ARCH review), BILL for db-billing seed | P2-2 |
| P2-5 | `@nexuscore/observability`: pino, OTel bootstrap, HTTP + BullMQ propagation helpers | BE | P2-2 |
| P2-6 | `@nexuscore/service-kit`: config loader, CLS context, error filter/envelope/BigInt, idempotency interceptor, ServiceToken signer/verifier/guard, InternalHttpClient (timeout, breaker), outbox writer, inbox helper, UsageMeter, health | BE (ARCH review) | P2-3, P2-5 |
| P2-7 | `apps/core-api` skeleton: public listener :4000 + internal listener :4100, Health, Swagger | BE | P2-4, P2-6 |
| P2-8 | `apps/billing-service` skeleton: :4300 + internal :4200, Health, Swagger | BILL | P2-4, P2-6 |
| P2-9 | `apps/worker` skeleton: both domain libraries, BullMQ connection, outbox relays for both schemas (dispatch per `EVENT_SUBSCRIPTIONS`), inbox consumer base, health :4400 | BE | P2-7, P2-8 |
| P2-10 | `apps/web` skeleton: AntD + Tailwind, TanStack Query, api-client, rewrites to core-api / billing-service per ARCHITECTURE §6.1 | FE | P2-3 |
| P2-11 | Docker Compose (postgres with schema/role init, redis, mailpit, minio, otel-collector, jaeger, migrate-core, migrate-billing, 3 services, web; `edge` + `internal` networks) + Dockerfiles | QA | P2-7..10 |
| P2-12 | GitHub Actions: lint, typecheck, unit, integration (per service, with Postgres/Redis services), per-schema migration + drift checks, cross-schema isolation test, build, gitleaks, osv-scanner, Trivy | QA | P2-11 |
| P2-13 | Service-token key generation script (dev Ed25519 keys) + internal ping endpoints proving signed calls both ways | BE | P2-6..8 |

### Phase 3 — Authentication & multi-tenancy
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P3-1 | Better Auth integration in core-api AuthModule (config per AUTHORIZATION §1.2), mount `/api/auth/*`, SessionGuard, `@Public` | AUTH | P2 |
| P3-2 | Email delivery: `Mailer` port, SMTP adapter, worker `notification.deliver-email`, templates (verify, reset, invite) | BE | P2-7 |
| P3-3 | AuditLogsModule core: `AuditService.record()` + append-only trigger tested | BE | P2-4 |
| P3-4 | UsersModule: `/me`, profile update, platform-role field, disable user | AUTH | P3-1 |
| P3-5 | OrganizationsModule: create org (owner membership tx), get/update, slug rules, TenantContextGuard, `/me/organizations` | BE | P3-1 |
| P3-6 | Tenant Prisma extension complete (both db packages) + repository base class + lint rule | BE (ARCH review) | P2-4 |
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
| P4-10 | core internal APIs: `authz/resolve`, org summary, usage gauges, billing contacts; Redis version keys (`authz:ver`, `user:ver`, `sess:revoked`) | AUTH + BE | P4-2 |

### Phase 5 — Subscription & entitlement engine
| ID | Item | Owner | Depends on |
|---|---|---|---|
| P5-0 | billing-service PrincipalModule (principal resolution + cache) and AccountsModule; org provisioning saga consumer + `ensure` + provisioning-scan | BILL | P4-10, P2-9 |
| P5-1 | Plans/prices/features/plan entitlements seed + admin CRUD services; FeatureCatalogSync from manifests | BILL | P5-0 |
| P5-2 | SubscriptionStateMachine (pure) + SubscriptionsService transitions + events | BILL | P5-1 |
| P5-3 | EntitlementsService + internal `GET /internal/v1/entitlements/:orgId` + `ent:ver` key + `entitlements.changed`; core EntitlementsClient + EntitlementGuard + degraded/fail-closed rules | BILL (billing side), BE (core client) | P5-1 |
| P5-4 | Limit enforcement hooks: `limit.members` in invitations/memberships (advisory lock) | BILL + AUTH | P5-3 |
| P5-5 | UsageModule: consume, Redis counters, flush job, usage endpoints, `meter.api_requests` interceptor | BILL | P5-3 |
| P5-6 | Trials, cancel/resume, fallback plan, lifecycle scan jobs (trial expiry, grace, suspension) | BILL | P5-2 |
| P5-7 | Web: pricing page, subscription overview, plan change UI (no payment yet), usage view | FE | P5-2..5 |
| P5-8 | Security test #8 (subscription bypass) + billing-down / core-down failure-mode tests | QA | P5-4 |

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
| P7-1 | Audit log query API (cursor, filters) + export job (`flag.audit_export`) + `audit.record_requested` / `notification.requested` consumers for billing events | BE | P3-3, P5-3 |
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
| P9-2 | Platform admin area: organizations, users, plans, subscriptions, payments, modules, settings, activity (core admin + `/admin/billing/*`) | FE + BE + BILL (admin controllers) | P6, P7, P8 |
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
| P11-2 | Postgres RLS defence-in-depth (MULTI-TENANCY §8) — **done**; mTLS for internal traffic in staging — plan documented (SECURITY §3.10a), implementation deferred to Phase 12 deployment | BE + ARCH + QA |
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
| **M0 Foundation** | `docker compose up` runs postgres (2 schemas, 4 roles), redis, web, core-api, billing-service, worker; health green on all; signed internal ping both directions; an outbox event from each service reaches a consumer in the other domain; both migrations apply; CI green | end of Week 1 |
| **M1 Identity & tenancy** | Sign up → verify email → create org → see workspace; cross-tenant harness passing on existing routes; `organization.created` provisions billing account (free plan) | Week 3 |
| **M2 Team & RBAC** | Invite → accept → assign roles/overrides → permission-gated UI and API; security tests #2–#6 green | Week 5 |
| **M3 Monetisation** | Trial → checkout (Stripe test + Chapa/ArifPay sandbox) → active → renewal → past_due → suspended paths; entitlements enforced; #7, #8 green | Week 8 |
| **M4 Platform services** | Audit viewer, settings, notifications (in-app + email) working across features | Week 9 |
| **M5 Extensibility** | Marketplace install of a module with entitlement + permission + navigation; #9 green | Week 11 |
| **M6 Product complete** | Admin area + two demo modules + Playwright critical flows green | Week 13 |
| **M7 Release candidate** | SECURITY §4 all green, load targets met, deployment & backup docs, release report | Week 15 |

## 4. Week 1 plan (Phase 2 — monorepo, three-service skeleton & infrastructure)

Goal: reach **M0**. No business modules. Starts after the orchestrator confirms this revision.

| Day | Tasks | Owner | Output / acceptance |
|---|---|---|---|
| 1 | P2-1 workspace (`apps/*`, `packages/*`, `plugins/*`), `turbo.json` (`build`, `dev`, `lint`, `typecheck`, `test`, `test:int`, `db:generate`, `db:migrate:core`, `db:migrate:billing`), Node 22, `.gitignore`, `.env.example` for each service | QA | `pnpm install`, `pnpm turbo run lint` succeed |
| 1 | P2-2 `@nexuscore/config` incl. boundary rules: core-api ⟂ db-billing, billing-service ⟂ db-core, web ⟂ db-* | QA | A deliberate forbidden import fails lint (test fixture) |
| 2 | P2-3 contracts packaging (tsup, zod dep), `tsc --noEmit` clean | BE (ARCH review) | `pnpm --filter @nexuscore/contracts build` |
| 2 | P2-4 `db-core` & `db-billing`: Prisma 6, custom outputs, `migrate dev --create-only` → append DATABASE §9.1/§9.2 SQL; `infra/postgres-init/01-schemas.sql` (§9.3); seed skeletons (idempotent) | BE + BILL (ARCH review) | Both migrations apply on clean Compose Postgres as migrator roles; seeds run twice cleanly; `nexus_core` cannot read `billing.*` (test) |
| 2 | P2-11 (part) Compose infra containers with health checks | QA | `docker compose up -d postgres redis mailpit minio otel-collector jaeger` healthy |
| 3 | P2-5 observability; P2-6 service-kit (CLS, error filter, envelope, BigInt, ServiceToken sign/verify + guard, InternalHttpClient, outbox writer, inbox helper) with unit tests | BE | service-kit unit tests pass (token: valid / expired / wrong aud / replay / out-of-scope) |
| 3 | P2-7 core-api and P2-8 billing-service skeletons: Config, Core, Database, Health on public port; Internal listener with `GET /internal/v1/ping` behind ServiceTokenGuard; Swagger | BE, BILL | `/health/ready` green (own schema + Redis); P2-13 signed ping core↔billing succeeds, unsigned → 401 |
| 4 | P2-9 worker: imports both domain libraries, two Prisma clients, outbox relays for `core` and `billing` (`FOR UPDATE SKIP LOCKED`), dispatch via `EVENT_SUBSCRIPTIONS`, inbox base consumer, health :4400 | BE | Integration test: a test event written to `core.outbox_events` is consumed once by a billing-domain test consumer (inbox dedupe proven by double delivery) and vice versa |
| 4 | P2-10 web: Next.js App Router, AntD + Tailwind (theme in `@nexuscore/ui`), TanStack Query provider, `api-client` (envelope/error types), rewrites per ARCHITECTURE §6.1 | FE | web calls `/api/v1/health`-style ping on both services through rewrites |
| 5 | P2-11 Dockerfiles (multi-stage, non-root) for core-api, billing-service, worker, web; full Compose with `edge`/`internal` networks and migrate jobs; P2-12 CI workflows | QA | `docker compose up` brings all 4 app containers healthy; internal ports not reachable from `edge`; CI green on PR; images scanned |
| 5 | Review: ARCH verifies boundaries, migrations match schemas, traces show one trace across web → billing → core internal call and outbox → worker consumer in Jaeger; ORCH updates PROGRESS.md with actual command outputs | ARCH, ORCH | M0 sign-off |

Week 1 risks: npm registry reliability in the dev environment; Prisma 6 two-client setup in the worker (mitigated by custom outputs); Ed25519 key handling in local dev (script generates `.env.local` keys, never committed).
