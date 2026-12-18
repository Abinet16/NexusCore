import { Injectable } from '@nestjs/common';
import type { AuditExport, Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

/** `audit_exports` is tenant-owned: every query goes through the tenant-scoped client. */
@Injectable()
export class AuditExportRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  create(
    organizationId: string,
    data: { requestedByUserId: string; filters: Prisma.InputJsonValue },
    tx: CoreTx,
  ): Promise<AuditExport> {
    return this.db({ organizationId }, tx).auditExport.create({
      data: { organizationId, requestedByUserId: data.requestedByUserId, filters: data.filters },
    });
  }

  find(organizationId: string, id: string): Promise<AuditExport | null> {
    return this.db({ organizationId }).auditExport.findFirst({ where: { id } });
  }
}
