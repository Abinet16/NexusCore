/**
 * Shared pure permission evaluator (AUTHORIZATION §5 steps 6–9, §10) — used by core-api's
 * AuthorizationService and billing-service's PrincipalGuard over the same {@link CompiledPermissionSet}:
 *
 *   S = { ('organization', O) } ∪ { (R.type, R.id) } ∪ R.ancestors
 *   any DENY for P with scope ∈ S                → DENY  (EXPLICIT_DENY)   ← deny always wins
 *   any grant (role or ALLOW override) for P ∈ S → ALLOW (GRANTED)
 *   otherwise                                     → DENY  (NO_GRANT)       ← default deny
 *
 * Owner computed grants, expiry and module filtering are applied when the set is compiled (core-api);
 * this function never needs the database.
 */
import {
  type AccessibleScopes,
  type AuthorizationDecision,
  type CompiledPermissionSet,
  ORGANIZATION_SCOPE_TYPE,
  type ResourceRef,
} from '@nexuscore/contracts';

export interface EvaluateOptions {
  /** Permission keys valid in the organization; anything else → UNKNOWN_PERMISSION (step 4). */
  knownPermissions?: ReadonlySet<string>;
}

const scopeKey = (type: string, id: string) => `${type}\u0000${id}`;

/** Applicable scopes for a check (AUTHORIZATION §4). */
export function applicableScopes(organizationId: string, resource?: ResourceRef): Set<string> {
  const scopes = new Set([scopeKey(ORGANIZATION_SCOPE_TYPE, organizationId)]);
  if (resource) {
    scopes.add(scopeKey(resource.type, resource.id));
    for (const ancestor of resource.ancestors ?? []) scopes.add(scopeKey(ancestor.type, ancestor.id));
  }
  return scopes;
}

export function evaluatePermission(
  set: CompiledPermissionSet,
  organizationId: string,
  permission: string,
  resource?: ResourceRef,
  options: EvaluateOptions = {},
): AuthorizationDecision {
  if (options.knownPermissions && !options.knownPermissions.has(permission))
    return { allowed: false, reason: 'UNKNOWN_PERMISSION' };
  const scopes = applicableScopes(organizationId, resource);
  const scoped = (entries: CompiledPermissionSet['scopedGrants']) =>
    entries.some(([key, type, id]) => key === permission && scopes.has(scopeKey(type, id)));

  if (set.orgDenies.includes(permission as never) || scoped(set.scopedDenies))
    return { allowed: false, reason: 'EXPLICIT_DENY' };
  if (set.orgGrants.includes(permission as never) || scoped(set.scopedGrants))
    return { allowed: true, reason: 'GRANTED' };
  return { allowed: false, reason: 'NO_GRANT' };
}

/** Org-wide effective permission keys after deny precedence (UI gating, grant ceiling). */
export function effectiveOrgPermissions(set: CompiledPermissionSet): string[] {
  const denied = new Set<string>(set.orgDenies);
  return [...new Set<string>(set.orgGrants)].filter((key) => !denied.has(key)).sort();
}

/**
 * Lists for users with resource-scoped grants (AUTHORIZATION §4 `resolveAccessibleScopes`): which ids of
 * `resourceType` the permission is held on. Ancestor inheritance is the repository's concern (it knows
 * the hierarchy); `deniedIds` must always be excluded.
 */
export function resolveAccessibleScopes(
  set: CompiledPermissionSet,
  permission: string,
  resourceType: string,
): AccessibleScopes {
  const deniedIds = [
    ...new Set(set.scopedDenies.filter(([k, t]) => k === permission && t === resourceType).map(([, , id]) => id)),
  ].sort();
  if (set.orgDenies.includes(permission as never)) return { all: false, ids: [], deniedIds };
  if (set.orgGrants.includes(permission as never)) return { all: true, deniedIds };
  const denied = new Set(deniedIds);
  const ids = [
    ...new Set(set.scopedGrants.filter(([k, t]) => k === permission && t === resourceType).map(([, , id]) => id)),
  ]
    .filter((id) => !denied.has(id))
    .sort();
  return { all: false, ids, deniedIds };
}

/** Cache lifetime for a compiled set: `min(maxSeconds, nextExpiry − now)`, at least 1 s (AUTHORIZATION §7). */
export function permissionSetTtlSeconds(
  set: Pick<CompiledPermissionSet, 'nextExpiry'>,
  maxSeconds: number,
  now = Date.now(),
): number {
  if (!set.nextExpiry) return maxSeconds;
  const remaining = Math.floor((Date.parse(set.nextExpiry) - now) / 1000);
  return Math.max(1, Math.min(maxSeconds, remaining));
}
