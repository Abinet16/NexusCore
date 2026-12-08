import { Injectable } from '@nestjs/common';
import { ORGANIZATION_SCOPE_TYPE, type TenantContext } from '@nexuscore/contracts';
import type { Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';
import { ASSIGNMENT_RECORD_SELECT } from '../../memberships/infrastructure/members.repository.js';
import type { AssignmentRecord } from '../../memberships/domain/member.mapper.js';

type Ctx = Pick<TenantContext, 'organizationId'>;

export interface RoleRecord {
  id: string;
  organizationId: string | null;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  permissions: { permission: { key: string } }[];
}

const ROLE_SELECT = {
  id: true,
  organizationId: true,
  key: true,
  name: true,
  description: true,
  isSystem: true,
  permissions: { select: { permission: { select: { key: true } } } },
} as const;

/** `roles` is hybrid (NULL org = system): reads filter `org OR system`, writes always target `organization_id = org`. */
@Injectable()
export class RolesRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  private visible(ctx: Ctx): Prisma.RoleWhereInput {
    return { OR: [{ organizationId: null, isSystem: true }, { organizationId: ctx.organizationId }] };
  }

  async list(
    ctx: Ctx,
    query: { page: number; pageSize: number; type?: 'system' | 'custom' },
  ): Promise<{ rows: RoleRecord[]; total: number }> {
    const where: Prisma.RoleWhereInput = {
      AND: [this.visible(ctx), query.type ? { isSystem: query.type === 'system' } : {}],
    };
    const db = this.unscoped();
    const [rows, total] = await Promise.all([
      db.role.findMany({
        where,
        orderBy: [{ isSystem: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        select: ROLE_SELECT,
      }),
      db.role.count({ where }),
    ]);
    return { rows, total };
  }

  find(ctx: Ctx, roleId: string, tx?: CoreTx): Promise<RoleRecord | null> {
    return this.unscoped(tx).role.findFirst({
      where: { AND: [{ id: roleId }, this.visible(ctx)] },
      select: ROLE_SELECT,
    });
  }

  /** Assignments held by ACTIVE / SUSPENDED memberships of this org, per role. */
  async memberCounts(ctx: Ctx, roleIds: readonly string[]): Promise<Map<string, number>> {
    const rows = await this.db(ctx).membershipRole.groupBy({
      by: ['roleId'],
      where: { roleId: { in: [...roleIds] }, membership: { status: { in: ['ACTIVE', 'SUSPENDED'] } } },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.roleId, r._count._all]));
  }

  async permissionIds(keys: readonly string[], tx: CoreTx): Promise<string[]> {
    const rows = await this.unscoped(tx).permission.findMany({
      where: { key: { in: [...keys] } },
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  async create(
    ctx: Ctx,
    data: { key: string; name: string; description: string | null; createdById: string },
    permissionKeys: readonly string[],
    tx: CoreTx,
  ): Promise<RoleRecord> {
    const role = await this.unscoped(tx).role.create({
      data: { ...data, organizationId: ctx.organizationId, isSystem: false },
      select: { id: true },
    });
    await this.replacePermissions(ctx, role.id, permissionKeys, tx);
    return (await this.find(ctx, role.id, tx))!;
  }

  async update(ctx: Ctx, roleId: string, data: { name?: string; description?: string | null }, tx: CoreTx) {
    const { count } = await this.unscoped(tx).role.updateMany({
      where: { id: roleId, organizationId: ctx.organizationId, isSystem: false },
      data,
    });
    return count === 1 ? this.find(ctx, roleId, tx) : null;
  }

  /** Custom roles of this org only (system roles are never matched). */
  async replacePermissions(ctx: Ctx, roleId: string, permissionKeys: readonly string[], tx: CoreTx): Promise<void> {
    const owned = await this.unscoped(tx).role.count({
      where: { id: roleId, organizationId: ctx.organizationId, isSystem: false },
    });
    if (owned !== 1) throw new Error('replacePermissions: not a custom role of this organization');
    const ids = await this.permissionIds(permissionKeys, tx);
    await this.unscoped(tx).rolePermission.deleteMany({ where: { roleId } });
    if (ids.length)
      await this.unscoped(tx).rolePermission.createMany({
        data: ids.map((permissionId) => ({ roleId, permissionId })),
      });
  }

  async delete(ctx: Ctx, roleId: string, tx: CoreTx): Promise<boolean> {
    const { count } = await this.unscoped(tx).role.deleteMany({
      where: { id: roleId, organizationId: ctx.organizationId, isSystem: false },
    });
    return count === 1;
  }

  // ---- assignments (membership_roles, tenant-owned) -----------------------------------------------------

  listAssignments(ctx: Ctx, membershipId: string, tx?: CoreTx): Promise<AssignmentRecord[]> {
    return this.db(ctx, tx).membershipRole.findMany({
      where: { membershipId },
      orderBy: { createdAt: 'asc' },
      select: ASSIGNMENT_RECORD_SELECT,
    });
  }

  findAssignment(ctx: Ctx, membershipId: string, assignmentId: string, tx?: CoreTx): Promise<AssignmentRecord | null> {
    return this.db(ctx, tx).membershipRole.findFirst({
      where: { id: assignmentId, membershipId },
      select: ASSIGNMENT_RECORD_SELECT,
    });
  }

  async createAssignment(
    ctx: Ctx,
    data: { membershipId: string; roleId: string; scopeType: string; scopeId: string; assignedById: string },
    tx: CoreTx,
  ): Promise<AssignmentRecord> {
    return this.db(ctx, tx).membershipRole.create({
      data: { organizationId: ctx.organizationId, ...data },
      select: ASSIGNMENT_RECORD_SELECT,
    });
  }

  async deleteAssignment(ctx: Ctx, assignmentId: string, tx: CoreTx): Promise<void> {
    await this.db(ctx, tx).membershipRole.delete({ where: { id: assignmentId } });
  }

  /** Assignments of a role in this org (for delete / reassign). */
  assignmentsOfRole(
    ctx: Ctx,
    roleId: string,
    tx?: CoreTx,
  ): Promise<{ id: string; membershipId: string; scopeType: string; scopeId: string }[]> {
    return this.db(ctx, tx).membershipRole.findMany({
      where: { roleId },
      select: { id: true, membershipId: true, scopeType: true, scopeId: true },
    });
  }

  async reassign(ctx: Ctx, fromRoleId: string, toRoleId: string, assignedById: string, tx: CoreTx): Promise<number> {
    const rows = await this.assignmentsOfRole(ctx, fromRoleId, tx);
    if (rows.length === 0) return 0;
    await this.db(ctx, tx).membershipRole.createMany({
      data: rows.map((r) => ({
        organizationId: ctx.organizationId,
        membershipId: r.membershipId,
        roleId: toRoleId,
        scopeType: r.scopeType === ORGANIZATION_SCOPE_TYPE ? ORGANIZATION_SCOPE_TYPE : r.scopeType,
        scopeId: r.scopeId,
        assignedById,
      })),
      skipDuplicates: true,
    });
    return rows.length;
  }
}
