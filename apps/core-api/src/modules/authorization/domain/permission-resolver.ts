/**
 * Org-wide permission evaluation (AUTHORIZATION §5 steps 5–9 for checks without a resource):
 * explicit DENY overrides win, then role grants / ALLOW overrides, otherwise default deny. The `owner`
 * system role grants every permission valid in the organization (computed, never stored) and owner
 * memberships ignore overrides.
 *
 * Interim (P3): core permissions only, no resource scopes, no compiled-set cache. P4-2 replaces the
 * loader with the compiled-set cache keyed on `authz_version` and adds scopes + module permissions;
 * this pure function keeps the decision rules.
 */
import { CORE_PERMISSION_DEFINITIONS, SYSTEM_ROLES, type AuthorizationDecision } from '@nexuscore/contracts';

export interface OrgWideGrantSet {
  roleKeys: readonly string[];
  /** Permission keys granted by the membership's org-scoped role assignments (stored grants). */
  roleGrants: readonly string[];
  allowOverrides: readonly string[];
  denyOverrides: readonly string[];
}

const ALL_CORE_PERMISSIONS: readonly string[] = CORE_PERMISSION_DEFINITIONS.map((d) => d.key);

export function evaluateOrgWide(set: OrgWideGrantSet, permission: string): AuthorizationDecision {
  // Step 4: unknown permission keys are denied (module permissions join the catalog with P8).
  if (!ALL_CORE_PERMISSIONS.includes(permission)) return { allowed: false, reason: 'UNKNOWN_PERMISSION' };
  // Owner: every permission, overrides never apply to owner memberships.
  if (set.roleKeys.includes(SYSTEM_ROLES.OWNER)) return { allowed: true, reason: 'GRANTED' };
  if (set.denyOverrides.includes(permission)) return { allowed: false, reason: 'EXPLICIT_DENY' };
  if (set.roleGrants.includes(permission) || set.allowOverrides.includes(permission))
    return { allowed: true, reason: 'GRANTED' };
  return { allowed: false, reason: 'NO_GRANT' };
}

/** Org-wide effective permission keys (for UI gating / tests). */
export function effectiveOrgWidePermissions(set: OrgWideGrantSet): string[] {
  if (set.roleKeys.includes(SYSTEM_ROLES.OWNER)) return [...ALL_CORE_PERMISSIONS];
  const granted = new Set([...set.roleGrants, ...set.allowOverrides]);
  for (const denied of set.denyOverrides) granted.delete(denied);
  return [...granted].sort();
}
