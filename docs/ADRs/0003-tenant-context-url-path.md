# ADR-0003: Tenant context via URL path `/api/v1/orgs/:orgId`

- Status: Accepted (user approval 2026-12-07) · Date: 2026-12-05

## Context
Users belong to many organizations. The API must know the target organization per request and never trust it without verifying membership. Options: path segment, `X-Organization-Id` header, server-side "active organization" stored in the session, subdomain.

## Decision
The organization is always explicit in the path for tenant routes: `/api/v1/orgs/:orgId/...` (UUID, not slug). No header or session-stored active org is read. `TenantContextGuard` verifies an ACTIVE membership on every request. The UI uses `/o/[orgSlug]/...` and resolves slug → id.

## Consequences
+ Self-describing, visible in logs/traces/audit, cache- and bookmark-friendly, works with multiple tabs on different orgs, no hidden state, easy route-matrix testing for cross-tenant access.
+ Clear separation of user (`/me`), tenant (`/orgs/:orgId`) and platform (`/admin`) scopes.
− Longer URLs; every tenant client call needs the orgId (handled by api-client helpers).

## Alternatives
Header (invisible in URLs, easy to forget, proxies/caches ignore it); session active org (breaks multi-tab, hidden state, race conditions); subdomain (DNS/TLS complexity, not needed for MVP).
