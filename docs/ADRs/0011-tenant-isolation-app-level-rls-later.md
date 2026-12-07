# ADR-0011: Application-level tenant isolation now, Postgres RLS as hardening

- Status: Accepted (user approval 2026-12-07) · Date: 2026-12-05

## Context
Shared-schema multi-tenancy needs reliable isolation. Postgres RLS gives database-enforced isolation but complicates Prisma usage (per-transaction `set_config`, pooled connections, system jobs needing bypass).

## Decision
MVP enforces isolation in the application: org from path + membership guard, tenant-scoped Prisma client extension that injects `organization_id` filters/values, repository contract requiring `TenantContext`, lint rules restricting raw Prisma access, mandatory cross-tenant test suites. In Phase 11, add RLS policies on tenant tables as defence in depth, set via `set_config('app.org_id', …, true)` inside the tenant client's transactions, with a separate BYPASSRLS role for system jobs.

## Consequences
+ Fast delivery with strong, testable guarantees; RLS later catches residual bugs.
− Until Phase 11 a coding error could leak data — mitigated by extension, lint and release-gate tests.
