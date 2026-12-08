import { Injectable } from '@nestjs/common';
import { ORGANIZATION_SCOPE_TYPE, type TenantContext } from '@nexuscore/contracts';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';
import type { OrgWideGrantSet } from '../domain/permission-resolver.js';

@Injectable()
export class AuthorizationRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  /** Org-scoped role assignments (+ their stored grants) and non-expired org-scoped overrides of a membership. */
  async loadOrgWideGrants(
    ctx: Pick<TenantContext, 'organizationId' | 'membershipId'>,
    tx?: CoreTx,
  ): Promise<OrgWideGrantSet> {
    const db = this.db(ctx, tx);
    const scope = { scopeType: ORGANIZATION_SCOPE_TYPE, scopeId: ctx.organizationId };
    const [assignments, overrides] = await Promise.all([
      db.membershipRole.findMany({
        where: { membershipId: ctx.membershipId, ...scope },
        select: { role: { select: { key: true, permissions: { select: { permission: { select: { key: true } } } } } } },
      }),
      db.membershipPermissionOverride.findMany({
        where: {
          membershipId: ctx.membershipId,
          ...scope,
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
        select: { effect: true, permission: { select: { key: true } } },
      }),
    ]);
    return {
      roleKeys: assignments.map((a) => a.role.key),
      roleGrants: [...new Set(assignments.flatMap((a) => a.role.permissions.map((p) => p.permission.key)))],
      allowOverrides: overrides.filter((o) => o.effect === 'ALLOW').map((o) => o.permission.key),
      denyOverrides: overrides.filter((o) => o.effect === 'DENY').map((o) => o.permission.key),
    };
  }
}
