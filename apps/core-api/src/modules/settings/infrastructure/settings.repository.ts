import { Injectable } from '@nestjs/common';
import type { Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

type Changes = { set: Record<string, unknown>; reset: string[] };

/** Storage for the three `*_settings` tables. Org rows are tenant-scoped; user rows filter by `user_id`. */
@Injectable()
export class SettingsRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  async orgValues(organizationId: string, tx?: CoreTx): Promise<Map<string, unknown>> {
    const rows = await this.db({ organizationId }, tx).organizationSetting.findMany({
      where: { organizationId },
      select: { key: true, value: true },
    });
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  async applyOrg(tx: CoreTx, organizationId: string, updatedById: string, c: Changes): Promise<void> {
    const db = this.db({ organizationId }, tx);
    for (const [key, value] of Object.entries(c.set)) {
      await db.organizationSetting.upsert({
        where: { organizationId_key: { organizationId, key } },
        create: { organizationId, key, value: value as Prisma.InputJsonValue, updatedById },
        update: { value: value as Prisma.InputJsonValue, updatedById },
      });
    }
    if (c.reset.length) await db.organizationSetting.deleteMany({ where: { organizationId, key: { in: c.reset } } });
  }

  async userValues(userId: string, tx?: CoreTx): Promise<Map<string, unknown>> {
    const rows = await this.unscoped(tx).userSetting.findMany({
      where: { userId },
      select: { key: true, value: true },
    });
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  async applyUser(tx: CoreTx, userId: string, c: Changes): Promise<void> {
    for (const [key, value] of Object.entries(c.set)) {
      await tx.userSetting.upsert({
        where: { userId_key: { userId, key } },
        create: { userId, key, value: value as Prisma.InputJsonValue },
        update: { value: value as Prisma.InputJsonValue },
      });
    }
    if (c.reset.length) await tx.userSetting.deleteMany({ where: { userId, key: { in: c.reset } } });
  }

  async platformValues(tx?: CoreTx): Promise<Map<string, unknown>> {
    const rows = await this.unscoped(tx).platformSetting.findMany({ select: { key: true, value: true } });
    return new Map(rows.map((r) => [r.key, r.value]));
  }

  async applyPlatform(tx: CoreTx, updatedById: string, c: Changes): Promise<void> {
    for (const [key, value] of Object.entries(c.set)) {
      await tx.platformSetting.upsert({
        where: { key },
        create: { key, value: value as Prisma.InputJsonValue, updatedById },
        update: { value: value as Prisma.InputJsonValue, updatedById },
      });
    }
    if (c.reset.length) await tx.platformSetting.deleteMany({ where: { key: { in: c.reset } } });
  }
}
