import { Injectable } from '@nestjs/common';
import type { Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

@Injectable()
export class ModuleHostRepository extends TenantRepository {
  constructor(private readonly client: PrismaService) {
    super(client);
  }

  /** The org's ACTIVE members among `userIds` (soft user references) with display data. */
  activeMembers(organizationId: string, userIds: string[]) {
    return this.db({ organizationId }).membership.findMany({
      where: { organizationId, status: 'ACTIVE', userId: { in: userIds } },
      select: { userId: true, user: { select: { name: true, image: true } } },
    });
  }

  async createNotifications(rows: Prisma.NotificationCreateManyInput[]): Promise<void> {
    if (rows.length) await this.client.notification.createMany({ data: rows });
  }

  /** Tenant-scoped client (unrestricted — wrap with `restrictToModuleModels` before handing it to module code). */
  tenantClient(organizationId: string, tx?: CoreTx): CoreTx {
    return this.db({ organizationId }, tx);
  }
}
