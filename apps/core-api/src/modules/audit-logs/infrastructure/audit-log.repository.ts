import { Injectable } from '@nestjs/common';
import type { Prisma } from '@nexuscore/db-core';

import type { CoreTx } from '../../../database/transaction-host.js';

export type AuditLogCreate = Prisma.AuditLogUncheckedCreateInput;

/**
 * `audit_logs` is hybrid (NULL organization = platform event) and append-only: this repository only
 * inserts; UPDATE/DELETE are rejected by the `audit_logs_no_update_delete` trigger (DATABASE §9.1).
 */
@Injectable()
export class AuditLogRepository {
  async insert(tx: CoreTx, data: AuditLogCreate): Promise<{ id: string }> {
    return tx.auditLog.create({ data, select: { id: true } });
  }
}
