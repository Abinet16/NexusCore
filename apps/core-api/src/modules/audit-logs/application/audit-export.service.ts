/**
 * AuditExportService (P7-1): export requests (`flag.audit_export`, enforced by EntitlementGuard on the route)
 * are stored PENDING in the caller's transaction together with their audit entry; the worker's
 * `audit.export-scan` job renders the CSV into AUDIT_EXPORT_DIR. Download streams that file (same org only).
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import { Injectable } from '@nestjs/common';
import type { AuditExportView, AuditLogFilter } from '@nexuscore/contracts';
import type { AuditExport, Prisma } from '@nexuscore/db-core';
import { AppException, InjectConfig } from '@nexuscore/service-kit';

import type { CoreApiConfig } from '../../../config/core-api.config.js';
import { TransactionHost } from '../../../database/transaction-host.js';
import type { RequestTenant } from '../../auth/auth.types.js';
import { AuditExportRepository } from '../infrastructure/audit-export.repository.js';
import { AuditService } from './audit.service.js';

export const toAuditExportView = (row: AuditExport): AuditExportView => ({
  id: row.id,
  status: row.status.toLowerCase() as AuditExportView['status'],
  format: 'csv',
  filters: row.filters as Record<string, unknown>,
  rowCount: row.rowCount,
  createdAt: row.createdAt.toISOString(),
  completedAt: row.completedAt?.toISOString() ?? null,
  downloadPath:
    row.status === 'COMPLETED' ? `/api/v1/orgs/${row.organizationId}/audit-logs/exports/${row.id}/download` : null,
});

const notFound = () => new AppException('NOT_FOUND', 'The requested resource was not found.');

@Injectable()
export class AuditExportService {
  constructor(
    private readonly repository: AuditExportRepository,
    private readonly audit: AuditService,
    private readonly tx: TransactionHost,
    @InjectConfig() private readonly config: CoreApiConfig,
  ) {}

  request(tenant: RequestTenant, filter: AuditLogFilter): Promise<AuditExportView> {
    const filters = JSON.parse(JSON.stringify(filter)) as Prisma.InputJsonValue; // Dates → ISO strings
    return this.tx.run(async (tx) => {
      const row = await this.repository.create(
        tenant.organizationId,
        { requestedByUserId: tenant.userId, filters },
        tx,
      );
      await this.audit.record(tx, {
        organizationId: tenant.organizationId,
        actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
        action: 'audit_logs.export_requested',
        resource: { type: 'audit_export', id: row.id },
        metadata: { filters },
      });
      return toAuditExportView(row);
    });
  }

  async get(tenant: Pick<RequestTenant, 'organizationId'>, id: string): Promise<AuditExportView> {
    const row = await this.repository.find(tenant.organizationId, id);
    if (!row) throw notFound();
    return toAuditExportView(row);
  }

  async openDownload(
    tenant: Pick<RequestTenant, 'organizationId'>,
    id: string,
  ): Promise<{ stream: NodeJS.ReadableStream; size: number; filename: string }> {
    const row = await this.repository.find(tenant.organizationId, id);
    if (!row) throw notFound();
    if (row.status !== 'COMPLETED' || !row.filePath)
      throw new AppException('CONFLICT', 'The export is not ready yet.', {
        meta: { status: row.status.toLowerCase() },
      });
    const root = path.resolve(this.config.AUDIT_EXPORT_DIR);
    const file = path.resolve(root, row.filePath);
    if (!file.startsWith(root + path.sep)) throw notFound(); // never serve outside the export directory
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) throw notFound();
    return { stream: createReadStream(file), size: info.size, filename: `audit-logs-${row.id}.csv` };
  }
}
