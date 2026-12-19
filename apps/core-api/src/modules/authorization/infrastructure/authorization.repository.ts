import { Injectable } from '@nestjs/common';
import {
  CORE_PERMISSION_DEFINITIONS,
  ORGANIZATION_SCOPE_TYPE,
  SYSTEM_ROLES,
  type TenantContext,
} from '@nexuscore/contracts';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';
import type { AssignmentRow, MembershipAuthzRows, OverrideRow } from '../domain/permission-set.js';

/** A permission valid in an organization (core, or of a module ACTIVE in it), with display metadata. */
export interface CatalogPermissionRow {
  key: string;
  description: string;
  scopableResourceTypes: string[];
  module: { key: string; name: string } | null;
}

const CORE_GROUPS = new Map<string, string>(CORE_PERMISSION_DEFINITIONS.map((d) => [d.key, d.group]));
export const permissionGroup = (row: Pick<CatalogPermissionRow, 'key' | 'module'>): string =>
  row.module?.name ?? CORE_GROUPS.get(row.key) ?? 'Other';

const ASSIGNMENT_SELECT = {
  id: true,
  scopeType: true,
  scopeId: true,
  role: {
    select: {
      id: true,
      key: true,
      name: true,
      isSystem: true,
      permissions: { select: { permission: { select: { key: true } } } },
    },
  },
} as const;

const OVERRIDE_SELECT = {
  id: true,
  effect: true,
  scopeType: true,
  scopeId: true,
  expiresAt: true,
  permission: { select: { key: true } },
} as const;

type AssignmentRecord = {
  id: string;
  scopeType: string;
  scopeId: string;
  role: { id: string; key: string; name: string; isSystem: boolean; permissions: { permission: { key: string } }[] };
};
type OverrideRecord = {
  id: string;
  effect: 'ALLOW' | 'DENY';
  scopeType: string;
  scopeId: string;
  expiresAt: Date | null;
  permission: { key: string };
};

const toAssignment = (a: AssignmentRecord): AssignmentRow => ({
  id: a.id,
  scopeType: a.scopeType,
  scopeId: a.scopeId,
  role: {
    id: a.role.id,
    key: a.role.key,
    name: a.role.name,
    isSystem: a.role.isSystem,
    permissionKeys: a.role.permissions.map((p) => p.permission.key),
  },
});
const toOverride = (o: OverrideRecord): OverrideRow => ({
  id: o.id,
  permissionKey: o.permission.key,
  effect: o.effect,
  scopeType: o.scopeType,
  scopeId: o.scopeId,
  expiresAt: o.expiresAt,
});

/** Reads for the authorization resolver (AUTHORIZATION §5): catalog of an org + RBAC rows of memberships. */
@Injectable()
export class AuthorizationRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  /** Permissions valid in the org: non-deprecated core permissions + those of modules ACTIVE in the org (§5 step 4). */
  async loadCatalog(organizationId: string, tx?: CoreTx): Promise<CatalogPermissionRow[]> {
    // `permissions` and `modules` are global tables; the installation filter is explicitly org-scoped.
    return this.unscoped(tx).permission.findMany({
      where: {
        isDeprecated: false,
        OR: [
          { moduleId: null },
          { module: { status: 'ACTIVE', installations: { some: { organizationId, status: 'ACTIVE' } } } },
        ],
      },
      orderBy: { key: 'asc' },
      select: {
        key: true,
        description: true,
        scopableResourceTypes: true,
        module: { select: { key: true, name: true } },
      },
    });
  }

  /** Subset of `keys` that are permissions owned by a module (regardless of activation in any org). */
  async moduleOwnedKeys(keys: readonly string[], tx?: CoreTx): Promise<Set<string>> {
    if (!keys.length) return new Set();
    const rows = await this.unscoped(tx).permission.findMany({
      where: { key: { in: [...keys] }, moduleId: { not: null } },
      select: { key: true },
    });
    return new Set(rows.map((r) => r.key));
  }

  /** Every role assignment (all scopes) and override (incl. expired — the compiler filters) of one membership. */
  async loadMembershipRows(
    ctx: Pick<TenantContext, 'organizationId'>,
    membershipId: string,
    tx?: CoreTx,
  ): Promise<MembershipAuthzRows> {
    const db = this.db(ctx, tx);
    const [assignments, overrides] = await Promise.all([
      db.membershipRole.findMany({ where: { membershipId }, select: ASSIGNMENT_SELECT }),
      db.membershipPermissionOverride.findMany({ where: { membershipId }, select: OVERRIDE_SELECT }),
    ]);
    return { assignments: assignments.map(toAssignment), overrides: overrides.map(toOverride) };
  }

  /**
   * Roles assignable in the org (system roles + the org's custom roles) among `roleIds`, with their stored
   * permission keys (owner: none stored — computed). Unknown ids / other tenants' roles are absent.
   */
  async findAssignableRoles(
    organizationId: string,
    roleIds: readonly string[],
    tx?: CoreTx,
  ): Promise<{ id: string; key: string; name: string; isSystem: boolean; permissionKeys: string[] }[]> {
    // `roles` is hybrid (NULL org = system role): filtered explicitly (MULTI-TENANCY §4.1).
    const rows = await this.unscoped(tx).role.findMany({
      where: {
        id: { in: [...roleIds] },
        OR: [{ organizationId: null, isSystem: true }, { organizationId }],
      },
      select: {
        id: true,
        key: true,
        name: true,
        isSystem: true,
        permissions: { select: { permission: { select: { key: true } } } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      key: r.key,
      name: r.name,
      isSystem: r.isSystem,
      permissionKeys: r.permissions.map((p) => p.permission.key),
    }));
  }

  /** RBAC rows of all ACTIVE memberships (billing contacts) keyed by membership id, with the users. */
  async loadActiveMembers(
    ctx: Pick<TenantContext, 'organizationId'>,
    tx?: CoreTx,
  ): Promise<{ membershipId: string; user: { id: string; email: string; name: string }; rows: MembershipAuthzRows }[]> {
    const rows = await this.db(ctx, tx).membership.findMany({
      where: { status: 'ACTIVE' },
      orderBy: { joinedAt: 'asc' },
      select: {
        id: true,
        user: { select: { id: true, email: true, name: true, disabledAt: true } },
        roles: { select: ASSIGNMENT_SELECT },
        overrides: { select: OVERRIDE_SELECT },
      },
    });
    return rows
      .filter((m) => m.user.disabledAt === null)
      .map((m) => ({
        membershipId: m.id,
        user: { id: m.user.id, email: m.user.email, name: m.user.name },
        rows: { assignments: m.roles.map(toAssignment), overrides: m.overrides.map(toOverride) },
      }));
  }
}

export interface MembershipAccessRow {
  id: string;
  userId: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'REMOVED';
  isOwner: boolean;
}

/** Membership lookups shared by the RBAC services (owner rules, last-owner checks, AUTHORIZATION §6). */
@Injectable()
export class MembershipAccessRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  private ownerAssignmentWhere(organizationId: string) {
    return {
      scopeType: ORGANIZATION_SCOPE_TYPE,
      scopeId: organizationId,
      role: { isSystem: true, key: SYSTEM_ROLES.OWNER, organizationId: null },
    };
  }

  /** A membership of this org (any status), or null — another org's id behaves as missing (404 policy). */
  async find(
    ctx: Pick<TenantContext, 'organizationId'>,
    membershipId: string,
    tx?: CoreTx,
  ): Promise<MembershipAccessRow | null> {
    const row = await this.db(ctx, tx).membership.findFirst({
      where: { id: membershipId },
      select: {
        id: true,
        userId: true,
        status: true,
        roles: { where: this.ownerAssignmentWhere(ctx.organizationId), select: { id: true }, take: 1 },
      },
    });
    if (!row) return null;
    return { id: row.id, userId: row.userId, status: row.status, isOwner: row.roles.length > 0 };
  }

  /** ACTIVE memberships holding the system owner role org-wide. */
  async countActiveOwners(ctx: Pick<TenantContext, 'organizationId'>, tx?: CoreTx): Promise<number> {
    return this.db(ctx, tx).membership.count({
      where: { status: 'ACTIVE', roles: { some: this.ownerAssignmentWhere(ctx.organizationId) } },
    });
  }
}

/** `organizations.authz_version` bumps (AUTHORIZATION §7) — inside the RBAC change's transaction. */
@Injectable()
export class AuthzVersionRepository {
  /** `authz_version + 1` on the org row (row lock held until commit → RBAC changes serialise per org). */
  async bump(tx: CoreTx, organizationId: string): Promise<number> {
    const row = await tx.organization.update({
      where: { id: organizationId },
      data: { authzVersion: { increment: 1 } },
      select: { authzVersion: true },
    });
    return row.authzVersion;
  }

  async current(tx: CoreTx, organizationId: string): Promise<number | null> {
    const row = await tx.organization.findUnique({ where: { id: organizationId }, select: { authzVersion: true } });
    return row?.authzVersion ?? null;
  }
}
