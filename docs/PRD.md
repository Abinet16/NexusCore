# NexusCore — Product Requirements Document (PRD)

Status: **Approved with changes (user, 2026-12-07) — Revision 2** · Owner: System Architect · Approver: Master Orchestrator

Related: [ARCHITECTURE](./ARCHITECTURE.md) · [DATABASE](./DATABASE.md) · [DEVELOPMENT-ROADMAP](./DEVELOPMENT-ROADMAP.md)

---

## 1. Product summary

NexusCore is a reusable, multi-tenant SaaS **platform foundation**. It ships the infrastructure every organization-based business application needs (identity, tenancy, memberships, RBAC, subscriptions, payments, entitlements, audit, settings, notifications, modules) so that vertical products — school management, restaurant/hotel, ERP/inventory, HR/payroll, project management — are built as **modules** on top of it instead of re-implementing the core.

It is not a dashboard template. Success means a new business module can be added without changing identity, tenancy, authorization or billing code.

## 2. Personas

| Persona | Description | Main goals |
|---|---|---|
| **Visitor** | Unauthenticated prospect | View landing and pricing, sign up |
| **Organization Owner** | Creates and owns an organization (tenant) | Configure org, invite members, pick plan, pay, install modules |
| **Organization Admin** | Delegated administrator | Manage members, roles, settings, modules |
| **Billing Manager** | Finance contact | Manage subscription, payment methods, invoices |
| **Member** | Regular user in one or more orgs | Use installed modules within granted permissions; switch orgs |
| **Platform Admin** | NexusCore operator staff | Manage plans, orgs, users, modules, view payments/system activity |
| **Platform Support** | Read-mostly operator staff | Investigate issues without mutating tenant data |
| **Module Developer** | Engineer building a first-party module | Ship a module via the plugin SDK and manifest |

## 3. Functional requirements

Requirement IDs are referenced by the roadmap and tests. **MVP** = in the first release; **Post-MVP** = designed for but not built now.

### 3.1 Identity & sessions (Better Auth)
| ID | Requirement | Scope |
|---|---|---|
| ID-1 | Email + password registration with email verification | MVP |
| ID-2 | Login / logout, HTTP-only secure session cookie | MVP |
| ID-3 | Password reset via emailed one-time token | MVP |
| ID-4 | List and revoke own active sessions; revoke all other sessions | MVP |
| ID-5 | Account management: update name, avatar, email (re-verify), password | MVP |
| ID-6 | Platform admin can disable a user (all sessions revoked, login blocked) | MVP |
| ID-7 | OAuth social login (Google/GitHub) | Post-MVP (schema ready: `accounts`) |
| ID-8 | TOTP 2FA, org-enforced 2FA | Post-MVP |
| ID-9 | SSO (SAML/OIDC per org), SCIM | Post-MVP |

### 3.2 Organizations & tenancy
| ID | Requirement | Scope |
|---|---|---|
| ORG-1 | Any verified user can create an organization; creator becomes **owner** | MVP |
| ORG-2 | Users can belong to many organizations and switch between them | MVP |
| ORG-3 | Every tenant-owned record is scoped to exactly one organization; cross-tenant access is impossible through the API | MVP |
| ORG-4 | Org profile: name, slug (unique, URL-safe), logo | MVP |
| ORG-5 | Ownership transfer (owner → another active member) | MVP |
| ORG-6 | Org deletion (soft delete, 30-day purge window, owner only, no active paid subscription) | MVP |
| ORG-7 | Platform admin can suspend/reactivate an organization | MVP |
| ORG-8 | Custom domains per org | Post-MVP |

### 3.3 Memberships & invitations
| ID | Requirement | Scope |
|---|---|---|
| MEM-1 | Invite by email with one or more roles; invitation expires (default 7 days) | MVP |
| MEM-2 | Invitation token is single-use, stored hashed, bound to the invited email | MVP |
| MEM-3 | Resend / revoke pending invitations | MVP |
| MEM-4 | Accept invitation as existing user or sign up then accept | MVP |
| MEM-5 | List, suspend, reactivate and remove members; removal revokes access immediately | MVP |
| MEM-6 | Member count constrained by plan entitlement `limit.members` (active members + pending invitations) | MVP |
| MEM-7 | A member can leave an org (except the last owner) | MVP |

### 3.4 Authorization (RBAC)
| ID | Requirement | Scope |
|---|---|---|
| AZ-1 | System roles: `owner`, `admin`, `billing_manager`, `member` (immutable, platform-defined) | MVP |
| AZ-2 | Org custom roles composed from the permission catalog (requires `flag.custom_roles`) | MVP |
| AZ-3 | Multiple roles per membership; roles may be org-wide or scoped to a resource | MVP |
| AZ-4 | Direct per-membership permission overrides (ALLOW / DENY), org-wide or resource-scoped, optional expiry | MVP |
| AZ-5 | Explicit DENY always wins; default is deny | MVP |
| AZ-6 | Anti-escalation: a user cannot grant permissions they do not hold, nor modify owners unless owner | MVP |
| AZ-7 | Backend is the only source of truth; frontend receives effective permissions for UX only | MVP |
| AZ-8 | Module permissions registered from module manifests, effective only while module is active | MVP |
| AZ-9 | ABAC conditions (time/IP/attribute policies) | Post-MVP |

### 3.5 Subscriptions, entitlements, usage
| ID | Requirement | Scope |
|---|---|---|
| BIL-1 | Platform-managed plan catalog with multiple prices (currency × interval) | MVP |
| BIL-2 | Subscription lifecycle: `trialing`, `active`, `past_due`, `suspended`, `cancelled`, `expired`, with enforced transitions | MVP |
| BIL-3 | Trials (plan `trialDays`), one trial per organization | MVP |
| BIL-4 | Renewal invoicing by the worker at period end | MVP |
| BIL-5 | Cancel immediately or at period end; resume before period end | MVP |
| BIL-6 | Upgrade immediately with proration; downgrade at period end | MVP |
| BIL-7 | Entitlements: boolean flags, limits (gauges), meters (counted per period), module gates | MVP |
| BIL-8 | Per-org entitlement overrides by platform admin | MVP |
| BIL-9 | Usage recording with idempotency keys; usage summary per period | MVP |
| BIL-10 | Fallback ("free") plan entitlements when no live subscription | MVP |
| BIL-11 | Seat-based (per-member) pricing, metered overage billing | Post-MVP |
| BIL-12 | Coupons / promotion codes | Post-MVP (invoice supports DISCOUNT lines) |

### 3.6 Payments & invoices
| ID | Requirement | Scope |
|---|---|---|
| PAY-1 | Provider-independent `PaymentProvider` interface | MVP |
| PAY-2 | Adapters: **Stripe** (cards, saved methods, off-session renewals), **Chapa** (ETB, hosted checkout), **ArifPay** (ETB, hosted checkout) | MVP |
| PAY-3 | Hosted checkout for invoice payment; redirect parameters are never trusted | MVP |
| PAY-4 | Signed webhook verification + idempotent processing + server-to-server verification | MVP |
| PAY-5 | Reconciliation job for uncertain payments | MVP |
| PAY-6 | Refunds (platform admin) where provider supports | MVP |
| PAY-7 | Invoices: gap-free number, line items, subtotal, discount, tax (basis points), total, currency, due date, status | MVP |
| PAY-8 | Invoice PDF download | MVP (server-rendered HTML→PDF in worker) |
| PAY-9 | Payment methods list / set default / detach (Stripe only in MVP) | MVP |
| PAY-10 | Manual/offline payments recorded by platform admin (`MANUAL` provider) | MVP |
| PAY-11 | Multi-jurisdiction tax engine | Post-MVP (single configurable rate in MVP) |

### 3.7 Audit, settings, notifications
| ID | Requirement | Scope |
|---|---|---|
| AUD-1 | Append-only audit log of all security- and money-relevant actions, incl. denied authorization attempts on privileged actions | MVP |
| AUD-2 | Org audit log viewer with filters (actor, action, resource, date) | MVP |
| AUD-3 | Platform-level audit (admin actions) | MVP |
| AUD-4 | Audit export (CSV) gated by `flag.audit_export` | MVP |
| SET-1 | Org settings (typed, namespaced, registry-validated) | MVP |
| SET-2 | User settings (theme, locale, last org) | MVP |
| SET-3 | Platform settings (grace period, fallback plan, tax rate, …) | MVP |
| NOT-1 | In-app notifications (list, unread count, mark read) | MVP |
| NOT-2 | Email notifications via worker, per-type user preferences | MVP |
| NOT-3 | Real-time push (SSE/WebSocket) | Post-MVP (polling in MVP) |

### 3.8 Modules / plugins
| ID | Requirement | Scope |
|---|---|---|
| MOD-1 | Module registry with versioned, validated manifests | MVP |
| MOD-2 | Install / activate / deactivate / uninstall / configure per org | MVP |
| MOD-3 | Install requires `modules.install` permission + required features entitlement + dependency check | MVP |
| MOD-4 | Module permissions and navigation registered from manifest | MVP |
| MOD-5 | Configuration validated against manifest JSON Schema | MVP |
| MOD-6 | Two demonstration modules: **Project Management**, **Reporting & Analytics** | MVP |
| MOD-7 | Third-party modules (out-of-process, signed, sandboxed) | Post-MVP |
| MOD-8 | Module upgrades between versions with migrations | Post-MVP (MVP: one published version per module, upgrade = admin-triggered re-pin) |

### 3.9 Frontend
Public pages (landing, pricing, login, register, password recovery, invitation acceptance), org dashboard (overview, org switcher, settings, members, invitations, roles, permissions, subscription, billing history, payment methods, invoices, module marketplace, installed modules, audit logs, notifications, personal settings) and a separate platform admin area — all **MVP**. Navigation is computed from core nav + installed modules + effective permissions (no menu table).

## 4. Non-functional requirements

| Area | Requirement |
|---|---|
| Security | OWASP ASVS L2 targets; see [SECURITY.md](./SECURITY.md). Zero known cross-tenant paths. |
| Performance | p95 < 300 ms for authenticated read endpoints at 50 rps on a single API instance; authorization check < 5 ms when cached. Verified in Phase 11: see [PERFORMANCE.md](./PERFORMANCE.md). |
| Availability | Stateless API and worker, horizontally scalable; target 99.9% for the hosted reference deployment. |
| Data | PostgreSQL 16, daily backups + PITR; reproducible Prisma migrations. |
| Money | Integer minor units + ISO-4217 currency everywhere; no floats. |
| Observability | Structured JSON logs with requestId/traceId/orgId/userId; OpenTelemetry traces + metrics; health endpoints. |
| Quality | TypeScript strict; lint/typecheck/unit/integration/e2e in CI; mandatory cross-tenant and authorization test suites. |
| Accessibility | WCAG 2.1 AA for core dashboard flows. |
| i18n | UI strings externalised; English MVP; Amharic Post-MVP. Currency formatting per locale. |

## 5. Finalized MVP scope

**In:** everything marked MVP above, delivered across Phases 2–12 of the roadmap.

**Explicit MVP simplifications (decisions):**
1. **App-managed subscriptions** — NexusCore owns the subscription lifecycle and renewal schedule for all providers; providers only collect payments (Stripe Billing subscriptions are not used). See ADR-0006.
2. **Single price per subscription** (no add-ons, no seat quantities). Seat limits are enforced via `limit.members` entitlement.
3. **One tax rate** per invoice (platform default, overridable per org via `taxExempt`).
4. **Only first-party, in-process modules**; no runtime upload of module code.
5. **Polling** for notifications (30 s) instead of push.
6. **Stripe is the only provider with saved payment methods / off-session renewal**; Chapa and ArifPay renewals send a payment link (hosted checkout per invoice).
7. **Org context in URL path** (`/api/v1/orgs/:orgId/...`). See ADR-0003.
8. **Application-level tenant isolation** (Prisma extension + repository contract + tests); Postgres RLS is Phase 11 hardening. See ADR-0011.
9. **Three backend services** (user decision): `core-api`, `billing-service`, `worker` — never more than three (ADR-0012), one Postgres instance with per-service schemas and Prisma 6 projects (ADR-0013).

**Out (Post-MVP):** OAuth, 2FA, SSO/SCIM, ABAC conditions, coupons, metered overage billing, seats pricing, tax engine, push notifications, third-party/sandboxed modules, module version migrations, custom domains, public API keys / personal access tokens.

## 6. Architectural risks

| # | Risk | Impact | Mitigation |
|---|---|---|---|
| R1 | A tenant-scoped query misses its `organizationId` filter | Cross-tenant data leak (release blocker) | Tenant-scoped Prisma extension, repositories require `TenantContext`, lint rule banning raw `prisma.<tenantModel>` outside repositories, mandatory cross-tenant e2e suite, Phase 11 RLS |
| R2 | Better Auth schema/API changes across versions | Auth breakage | Pin exact version; Better Auth confined to `AuthModule`; contract tests on session resolution |
| R3 | Better Auth's own organization plugin overlaps NexusCore tenancy | Two competing membership models | **Do not enable** the Better Auth organization/admin plugins; NexusCore owns orgs/memberships/invitations (ADR-0004) |
| R4 | Webhook duplication / out-of-order delivery / provider outage | Double-crediting, wrong subscription state | Unique `(provider, providerEventId)`, conditional state updates, server-to-server verify, reconciliation job |
| R5 | Chapa/ArifPay lack native recurring billing and robust webhook signing | Missed renewals, spoofed callbacks | App-managed renewals; always verify via provider API before applying a payment |
| R6 | Permission cache staleness after role/membership change | Removed user keeps access | `organizations.authz_version` bump in the same transaction as the change; cache key includes version; membership status checked on every request |
| R7 | Entitlement limit races (two concurrent invites exceed `limit.members`) | Plan bypass | Limit checks inside a transaction holding a per-org advisory lock |
| R8 | In-process modules can access everything in the core-api process | Module bug compromises core | Only first-party reviewed modules; modules consume core only through `@nexuscore/plugin-sdk` services; module data access via tenant-scoped client; lint boundaries |
| R9 | Single Prisma schema shared by core and modules | Schema ownership conflicts | Delimited per-module sections with table prefixes; Architect owns merges; consider Prisma multi-file schema later |
| R10 | Money precision / BigInt JSON serialization | Rounding bugs, serializer crashes | BigInt in DB, `number` in API guarded by `Number.isSafeInteger`, single serializer in contracts |
| R11 | Platform admins accessing tenant data | Privacy/compliance issue | Admin APIs are separate (`/api/v1/admin/*`), read-only views of tenant metadata, every admin action audited; no implicit tenant membership |
| R12 | Scope creep from 22 backend modules + full UI | Schedule slip | Strict phase gates; MVP simplifications above |
| R13 | Distributed-system failure modes between core-api and billing-service | Stale entitlements, stuck provisioning, outage coupling | Version keys in Redis, outbox/inbox, choreographed sagas with repair jobs, fail-closed rules, circuit breakers (ARCHITECTURE §6.5, §7) |
| R14 | Internal API exposure | Bypass of tenant/authz checks | Private ports, Ed25519 service tokens, scope matrix, mTLS-ready (ADR-0014) |
| R15 | Two migration histories drift | Deploy failures | Per-schema CI migration + drift checks; no cross-schema FKs (ADR-0013) |

## 7. Decisions on previously open questions (user, 2026-12-07)

| # | Question | **Decision** |
|---|---|---|
| Q1 | Tax regime | Single platform tax rate `billing.tax_rate_bps`, **default 0 %**, configurable by platform admin; per-org `tax_exempt` |
| Q2 | Currencies per provider | **Stripe: USD; Chapa: ETB; ArifPay: ETB** |
| Q3 | Grace/suspension | **7 days** past_due → suspended; **30 days** suspended → expired |
| Q4 | Retention | Audit logs **400 days**; deleted orgs purged after 30 days |
| Q5 | Email provider | **SMTP** abstraction (Mailpit in dev); provider adapters later |
| Q6 | Org deletion with unpaid invoices | **Blocked** (billing deletion-eligibility check) |
| Q7 | Hosting | **Container images + Docker Compose** reference deployment |
| Q8 | Platform admin impersonation | **Not supported** |
| Q9 | Invoice legal requirements | Generic invoice with configurable seller details (`billing.seller_details`) |
| Q10 | Public API keys | **Post-MVP** |
| Q11 | Architecture | **Max 3 backend services**: core-api, billing-service, worker (ADR-0012) |
| Q12 | Prisma version | **Prisma 6** |
