/**
 * Pure permission checks for UI gating (AUTHORIZATION §5 subset). The input is the caller's effective
 * permission set from `GET /orgs/:orgId/context` — deny precedence is already applied server-side, so a
 * key is held org-wide iff it is listed in `permissions`; resource scopes come from `scopedPermissions`
 * (grants minus scoped denies). UX only: the API re-authorizes every request.
 */
import type { OrganizationContext } from '@nexuscore/contracts';

export type PermissionMode = 'all' | 'any';

export interface ResourceScope {
  type: string;
  id: string;
}

export type PermissionSource = Pick<OrganizationContext, 'permissions' | 'scopedPermissions'>;

export interface PermissionCheck {
  /** One key or several keys (combined with `mode`). */
  permission: string | readonly string[];
  /** `all` (default): every key is required; `any`: one is enough. */
  mode?: PermissionMode;
  /** Optional resource: a resource-scoped grant on it also counts. */
  resource?: ResourceScope;
}

function holds(source: PermissionSource, key: string, resource?: ResourceScope): boolean {
  if ((source.permissions as readonly string[]).includes(key)) return true;
  if (!resource) return false;
  return source.scopedPermissions.some(
    (grant) => grant.permission === key && grant.scope.type === resource.type && grant.scope.id === resource.id,
  );
}

/** Evaluates a {@link PermissionCheck} against an effective permission set (no keys → allowed). */
export function checkPermission(source: PermissionSource | null | undefined, check: PermissionCheck): boolean {
  if (!source) return false;
  const keys = typeof check.permission === 'string' ? [check.permission] : check.permission;
  if (keys.length === 0) return true;
  return check.mode === 'any'
    ? keys.some((key) => holds(source, key, check.resource))
    : keys.every((key) => holds(source, key, check.resource));
}
