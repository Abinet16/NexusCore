import { Injectable } from '@nestjs/common';
import type { TenantContext } from '@nexuscore/contracts';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';
import type { OverrideRecord } from '../../memberships/domain/member.mapper.js';
import { OVERRIDE_RECORD_SELECT } from '../../memberships/infrastructure/members.repository.js';

type Ctx = Pick<TenantContext, 'organizationId'>;

@Injectable()
export class OverridesRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  list(ctx: Ctx, membershipId: string, tx?: CoreTx): Promise<OverrideRecord[]> {
    return this.db(ctx, tx).membershipPermissionOverride.findMany({
      where: { membershipId },
      orderBy: { createdAt: 'asc' },
      select: OVERRIDE_RECORD_SELECT,
    });
  }

  find(ctx: Ctx, membershipId: string, overrideId: string, tx?: CoreTx): Promise<OverrideRecord | null> {
    return this.db(ctx, tx).membershipPermissionOverride.findFirst({
      where: { id: overrideId, membershipId },
      select: OVERRIDE_RECORD_SELECT,
    });
  }

  async findByKey(
    ctx: Ctx,
    key: { membershipId: string; permissionKey: string; scopeType: string; scopeId: string },
    tx: CoreTx,
  ): Promise<OverrideRecord | null> {
    return this.db(ctx, tx).membershipPermissionOverride.findFirst({
      where: {
        membershipId: key.membershipId,
        permission: { key: key.permissionKey },
        scopeType: key.scopeType,
        scopeId: key.scopeId,
      },
      select: OVERRIDE_RECORD_SELECT,
    });
  }

  async permissionId(key: string, tx: CoreTx): Promise<string | null> {
    return (await this.unscoped(tx).permission.findUnique({ where: { key }, select: { id: true } }))?.id ?? null;
  }

  async upsert(
    ctx: Ctx,
    data: {
      membershipId: string;
      permissionId: string;
      effect: 'ALLOW' | 'DENY';
      scopeType: string;
      scopeId: string;
      reason: string | null;
      expiresAt: Date | null;
      createdById: string;
    },
    tx: CoreTx,
  ): Promise<OverrideRecord> {
    const { membershipId, permissionId, scopeType, scopeId, ...rest } = data;
    return this.db(ctx, tx).membershipPermissionOverride.upsert({
      where: { membershipId_permissionId_scopeType_scopeId: { membershipId, permissionId, scopeType, scopeId } },
      create: { organizationId: ctx.organizationId, membershipId, permissionId, scopeType, scopeId, ...rest },
      update: { effect: rest.effect, reason: rest.reason, expiresAt: rest.expiresAt, createdById: rest.createdById },
      select: OVERRIDE_RECORD_SELECT,
    });
  }

  async delete(ctx: Ctx, overrideId: string, tx: CoreTx): Promise<void> {
    await this.db(ctx, tx).membershipPermissionOverride.delete({ where: { id: overrideId } });
  }
}
