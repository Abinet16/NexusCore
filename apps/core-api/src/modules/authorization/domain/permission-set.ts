/**
 * Compiled permission set (AUTHORIZATION §5 step 5, §7) — pure functions over the rows of ONE membership:
 *
 *   roleGrants = ⋃ permissions of the roles assigned to M, tagged with the assignment scope
 *                (system `owner` at org scope ⇒ every permission valid in O; computed, never stored)
 *   overrides  = non-expired ALLOW / DENY overrides of M, tagged with their scope
 *
 * Rows referring to permissions not valid in the organization (unknown, deprecated, module not ACTIVE)
 * and resource scopes the permission cannot be scoped to (`scopable_resource_types`) are dropped, so the
 * shared evaluator (`@nexuscore/service-kit` authz-evaluator) only ever sees effective rows. Owner
 * memberships ignore overrides (an org can never lock out its owner, §5).
 */
import {
  type CompiledPermissionSet,
  type EffectivePermissions,
  ORGANIZATION_SCOPE_TYPE,
  type PermissionKey,
  type ScopedGrant,
  SYSTEM_ROLES,
} from '@nexuscore/contracts';

export interface AssignmentRow {
  id: string;
  scopeType: string;
  scopeId: string;
  role: { id: string; key: string; name: string; isSystem: boolean; permissionKeys: readonly string[] };
}

export interface OverrideRow {
  id: string;
  permissionKey: string;
  effect: 'ALLOW' | 'DENY';
  scopeType: string;
  scopeId: string;
  expiresAt: Date | null;
}

export interface MembershipAuthzRows {
  assignments: readonly AssignmentRow[];
  overrides: readonly OverrideRow[];
}

/** Permission keys valid in an organization → resource types each may be scoped to. */
export type PermissionCatalog = ReadonlyMap<string, readonly string[]>;

export const isOrgScope = (organizationId: string, scopeType: string, scopeId: string): boolean =>
  scopeType === ORGANIZATION_SCOPE_TYPE && scopeId === organizationId;

/** The system `owner` role assigned organization-wide. */
export const isOwnerAssignment = (organizationId: string, a: AssignmentRow): boolean =>
  a.role.isSystem && a.role.key === SYSTEM_ROLES.OWNER && isOrgScope(organizationId, a.scopeType, a.scopeId);

export const hasOwnerRole = (organizationId: string, rows: Pick<MembershipAuthzRows, 'assignments'>): boolean =>
  rows.assignments.some((a) => isOwnerAssignment(organizationId, a));

type Applicability = 'org' | 'scoped' | null;

function applicability(
  organizationId: string,
  catalog: PermissionCatalog,
  permission: string,
  scopeType: string,
  scopeId: string,
): Applicability {
  const scopable = catalog.get(permission);
  if (!scopable) return null; // unknown / deprecated / module inactive
  if (scopeType === ORGANIZATION_SCOPE_TYPE) return scopeId === organizationId ? 'org' : null;
  return scopable.includes(scopeType) ? 'scoped' : null;
}

const isLive = (o: OverrideRow, now: Date) => o.expiresAt === null || o.expiresAt.getTime() > now.getTime();

const tupleKey = (t: readonly [string, string, string]) => t.join('\u0000');
function uniqueTuples(tuples: [PermissionKey, string, string][]): [PermissionKey, string, string][] {
  const seen = new Map<string, [PermissionKey, string, string]>();
  for (const t of tuples) seen.set(tupleKey(t), t);
  return [...seen.values()].sort((a, b) => tupleKey(a).localeCompare(tupleKey(b)));
}

export function compilePermissionSet(
  organizationId: string,
  rows: MembershipAuthzRows,
  catalog: PermissionCatalog,
  now: Date = new Date(),
): CompiledPermissionSet {
  if (hasOwnerRole(organizationId, rows))
    return {
      orgGrants: [...catalog.keys()].sort() as PermissionKey[],
      orgDenies: [],
      scopedGrants: [],
      scopedDenies: [],
      nextExpiry: null,
    };

  const orgGrants = new Set<string>();
  const orgDenies = new Set<string>();
  const scopedGrants: [PermissionKey, string, string][] = [];
  const scopedDenies: [PermissionKey, string, string][] = [];

  for (const a of rows.assignments)
    for (const key of a.role.permissionKeys) {
      const kind = applicability(organizationId, catalog, key, a.scopeType, a.scopeId);
      if (kind === 'org') orgGrants.add(key);
      else if (kind === 'scoped') scopedGrants.push([key as PermissionKey, a.scopeType, a.scopeId]);
    }

  let nextExpiry: Date | null = null;
  for (const o of rows.overrides) {
    if (!isLive(o, now)) continue;
    const kind = applicability(organizationId, catalog, o.permissionKey, o.scopeType, o.scopeId);
    if (!kind) continue;
    if (o.expiresAt && (!nextExpiry || o.expiresAt < nextExpiry)) nextExpiry = o.expiresAt;
    const key = o.permissionKey as PermissionKey;
    if (kind === 'org') (o.effect === 'DENY' ? orgDenies : orgGrants).add(key);
    else (o.effect === 'DENY' ? scopedDenies : scopedGrants).push([key, o.scopeType, o.scopeId]);
  }

  return {
    orgGrants: [...orgGrants].sort() as PermissionKey[],
    orgDenies: [...orgDenies].sort() as PermissionKey[],
    scopedGrants: uniqueTuples(scopedGrants),
    scopedDenies: uniqueTuples(scopedDenies),
    nextExpiry: nextExpiry ? nextExpiry.toISOString() : null,
  };
}

/** Explain view (GET …/members/:membershipId/effective-permissions): effective sets + every source row. */
export function explainPermissions(
  organizationId: string,
  membershipId: string,
  rows: MembershipAuthzRows,
  catalog: PermissionCatalog,
  now: Date = new Date(),
): EffectivePermissions {
  const set = compilePermissionSet(organizationId, rows, catalog, now);
  const denied = new Set<string>(set.orgDenies);
  const toScoped = ([permission, type, id]: [PermissionKey, string, string]): ScopedGrant => ({
    permission,
    scope: { type, id },
  });
  const sources: NonNullable<EffectivePermissions['sources']> = [];
  const owner = hasOwnerRole(organizationId, rows);

  for (const a of rows.assignments) {
    const keys = isOwnerAssignment(organizationId, a) ? [...catalog.keys()] : a.role.permissionKeys;
    for (const key of keys) {
      if (!applicability(organizationId, catalog, key, a.scopeType, a.scopeId)) continue;
      sources.push({
        permission: key as PermissionKey,
        effect: 'allow',
        kind: 'role',
        sourceId: a.id,
        sourceName: a.role.name,
        scope: { type: a.scopeType, id: a.scopeId },
      });
    }
  }
  if (!owner)
    for (const o of rows.overrides) {
      if (!isLive(o, now) || !applicability(organizationId, catalog, o.permissionKey, o.scopeType, o.scopeId)) continue;
      sources.push({
        permission: o.permissionKey as PermissionKey,
        effect: o.effect === 'DENY' ? 'deny' : 'allow',
        kind: 'override',
        sourceId: o.id,
        sourceName: o.effect === 'DENY' ? 'Direct deny' : 'Direct allow',
        scope: { type: o.scopeType, id: o.scopeId },
        ...(o.expiresAt ? { expiresAt: o.expiresAt.toISOString() } : {}),
      });
    }

  sources.sort((x, y) => x.permission.localeCompare(y.permission) || x.kind.localeCompare(y.kind));
  return {
    membershipId,
    permissions: set.orgGrants.filter((key) => !denied.has(key)),
    scopedGrants: set.scopedGrants.map(toScoped),
    scopedDenies: set.scopedDenies.map(toScoped),
    sources,
  };
}
