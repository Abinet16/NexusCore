/** AuditQueryService (P7-1): cursor-paginated read API over `audit_logs` (org-scoped and platform-wide). */
import { Injectable } from '@nestjs/common';
import type { AdminListAuditLogsQuery, AuditLogEntry, ListAuditLogsQuery } from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { buildAuditWhere, decodeAuditCursor, encodeAuditCursor, toAuditLogEntry } from '../domain/audit-query.js';
import { AuditLogRepository } from '../infrastructure/audit-log.repository.js';
import { AuditService } from './audit.service.js';

@Injectable()
export class AuditQueryService {
  constructor(
    private readonly repository: AuditLogRepository,
    private readonly audit: AuditService,
    private readonly tx: TransactionHost,
  ) {}

  list(tenant: Pick<RequestTenant, 'organizationId'>, query: ListAuditLogsQuery): Promise<PaginatedResult<AuditLogEntry>> {
    return this.page(tenant.organizationId, query);
  }

  async get(tenant: Pick<RequestTenant, 'organizationId'>, id: string): Promise<AuditLogEntry> {
    const row = await this.repository.findOne({ id, organizationId: tenant.organizationId });
    if (!row) throw new AppException('NOT_FOUND', 'The requested resource was not found.');
    return toAuditLogEntry(row);
  }

  /** Platform-wide listing; every read is itself audited (SECURITY §3.8). */
  async adminList(
    actor: AuthPrincipal,
    query: AdminListAuditLogsQuery,
  ): Promise<PaginatedResult<AuditLogEntry>> {
    const result = await this.page(query.organizationId, query);
    const { limit: _limit, cursor: _cursor, ...filters } = query;
    await this.tx.run((tx) =>
      this.audit.record(tx, {
        organizationId: query.organizationId ?? null,
        actor: { type: 'PLATFORM_ADMIN', userId: actor.userId },
        action: 'admin.audit_logs_viewed',
        resource: { type: 'audit_log', id: query.organizationId ?? 'platform' },
        metadata: { filters: JSON.parse(JSON.stringify(filters)) as unknown, returned: result.items.length },
      }),
    );
    return result;
  }

  private async page(
    organizationId: string | undefined,
    query: ListAuditLogsQuery | AdminListAuditLogsQuery,
  ): Promise<PaginatedResult<AuditLogEntry>> {
    const cursor = query.cursor ? decodeAuditCursor(query.cursor) : undefined;
    const rows = await this.repository.list(buildAuditWhere(organizationId, query, cursor), query.limit + 1);
    const hasMore = rows.length > query.limit;
    const items = hasMore ? rows.slice(0, query.limit) : rows;
    const last = items.at(-1);
    return paginated(items.map(toAuditLogEntry), {
      type: 'cursor',
      limit: query.limit,
      nextCursor: hasMore && last ? encodeAuditCursor(last) : null,
    });
  }
}
