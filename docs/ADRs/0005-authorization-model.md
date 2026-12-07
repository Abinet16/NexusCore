# ADR-0005: RBAC with scoped assignments, direct overrides and explicit deny precedence

- Status: Accepted (user approval 2026-12-07) · Date: 2026-12-05

## Context
Requirements: roles, permissions, role-permission mapping, membership-role assignment, resource-level scopes, direct permission overrides, explicit deny precedence, backend as source of truth, module-contributed permissions.

## Decision
- Global permission catalog (core + module manifests); roles grant only; system roles global & immutable; org custom roles.
- Assignments and overrides carry a scope tuple `(scopeType, scopeId)`; org-wide = `('organization', orgId)`.
- Resolution: membership must be ACTIVE → collect grants/overrides applicable to the org scope plus the resource and its ancestors → any DENY wins → any grant/ALLOW allows → otherwise deny.
- Owner role computed as all permissions active in the org; overrides cannot target owners.
- Compiled permission sets cached in Redis keyed by `organizations.authz_version`, bumped transactionally on any change.
Full detail: docs/AUTHORIZATION.md.

## Consequences
+ Flexible enough for module resource scoping; predictable deny semantics; O(1) invalidation.
− No ABAC conditions in MVP; lists for resource-scoped users need `resolveAccessibleScopes`.
