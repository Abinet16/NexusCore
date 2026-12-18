import { Injectable } from '@nestjs/common';
import type { AuditLog, Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import type { CoreTx } from '../../../database/transaction-host.js';
import { AUDIT_ORDER_BY } from '../domain/audit-query.js';

export type AuditLogCreate = Prisma.AuditLogUncheckedCreateInput;

/**
 * `audit_logs` is hybrid (NULL organization = platform event) and append-only: writes only insert;
 * UPDATE/DELETE are rejected by the `audit_logs_no_update_delete` trigger (DATABASE §9.1; only the
 * worker's retention purge may delete rows older than the retention window).
 * Hybrid models are not covered by the tenant-scoped client, so every read states its organization filter.
 */
@Injectable()
export class AuditLogRepository {
  constructor(private readonly prisma: PrismaService) {}

  async insert(tx: CoreTx, data: AuditLogCreate): Promise<{ id: string }> {
    return tx.auditLog.create({ data, select: { id: true } });
  }

  list(where: Prisma.AuditLogWhereInput, take: number): Promise<AuditLog[]> {
    return this.prisma.auditLog.findMany({ where, orderBy: AUDIT_ORDER_BY, take });
  }

  findOne(where: Prisma.AuditLogWhereInput): Promise<AuditLog | null> {
    return this.prisma.auditLog.findFirst({ where });
  }
}
