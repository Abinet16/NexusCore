import { Injectable } from '@nestjs/common';
import { ORGANIZATION_SCOPE_TYPE, type TenantContext } from '@nexuscore/contracts';
import type { OrganizationStatus } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

export interface UserMembershipRow {
  membershipId: string;
  organization: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
    status: OrganizationStatus;
  };
  roles: { id: string; key: string; name: string; isSystem: boolean }[];
}

@Injectable()
export class MembershipsRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  /** ACTIVE membership + org-wide role assignment, written through the tenant-scoped client. */
  async createWithRole(
    ctx: Pick<TenantContext, 'organizationId'>,
    data: { userId: string; roleId: string; assignedById: string | null },
    tx: CoreTx,
  ): Promise<{ id: string }> {
    const db = this.db(ctx, tx);
    const membership = await db.membership.create({
      data: { organizationId: ctx.organizationId, userId: data.userId, status: 'ACTIVE' },
      select: { id: true },
    });
    await db.membershipRole.create({
      data: {
        organizationId: ctx.organizationId,
        membershipId: membership.id,
        roleId: data.roleId,
        scopeType: ORGANIZATION_SCOPE_TYPE,
        scopeId: ctx.organizationId,
        assignedById: data.assignedById,
      },
    });
    return membership;
  }

  /**
   * User scope (GET /me/organizations): the caller's ACTIVE memberships across organizations. This is
   * the one deliberate cross-tenant read — it is keyed by the authenticated user's id and returns only
   * that user's own memberships in organizations that are not deleted.
   */
  async listActiveForUser(userId: string): Promise<UserMembershipRow[]> {
    const rows = await this.unscoped().membership.findMany({
      where: { userId, status: 'ACTIVE', organization: { status: { not: 'DELETED' } } },
      orderBy: { joinedAt: 'asc' },
      select: {
        id: true,
        organization: { select: { id: true, name: true, slug: true, logoUrl: true, status: true } },
        roles: {
          where: { scopeType: ORGANIZATION_SCOPE_TYPE },
          select: { role: { select: { id: true, key: true, name: true, isSystem: true } } },
        },
      },
    });
    return rows.map((r) => ({ membershipId: r.id, organization: r.organization, roles: r.roles.map((x) => x.role) }));
  }
}
