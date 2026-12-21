/**
 * AdminOrganizationsService (P9-2a, API-CONTRACTS §6.16): platform-admin organization list/detail and
 * suspend/reactivate. Suspension is enforced per request by TenantContextGuard / billing's PrincipalGuard
 * (org status is read from the database on every request), so it takes effect immediately. Each status change
 * commits the row, an audit entry (`platform.organization_suspended|reactivated`, actor PLATFORM_ADMIN) and an
 * `organization.status_changed` outbox event in one transaction.
 */
import { Injectable } from '@nestjs/common';
import {
  type AdminListOrganizationsQuery,
  type AdminOrganizationDetail,
  type AdminOrganizationSummary,
  EVENT_TYPES,
  type InstalledModuleSummary,
  type OrganizationStatus,
  type OrganizationStatusChangedEvent,
} from '@nexuscore/contracts';
import { AppException, paginated, type PaginatedResult, writeOutboxEvent } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import {
  type AdminOrganizationRow,
  AdminOrganizationsRepository,
} from '../infrastructure/admin-organizations.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AppException('NOT_FOUND', 'Organization not found.');
const lower = <T extends string>(v: T) => v.toLowerCase() as Lowercase<T>;

const toSummary = (o: AdminOrganizationRow): AdminOrganizationSummary => ({
  id: o.id,
  name: o.name,
  slug: o.slug,
  logoUrl: o.logoUrl,
  status: lower(o.status),
  memberCount: o._count.memberships,
  suspendedAt: o.suspendedAt?.toISOString() ?? null,
  suspendedReason: o.suspendedReason,
  createdAt: o.createdAt.toISOString(),
});

@Injectable()
export class AdminOrganizationsService {
  constructor(
    private readonly repo: AdminOrganizationsRepository,
    private readonly transactions: TransactionHost,
    private readonly audit: AuditService,
  ) {}

  async list(q: AdminListOrganizationsQuery): Promise<PaginatedResult<AdminOrganizationSummary>> {
    const { rows, total } = await this.repo.list(q);
    return paginated(rows.map(toSummary), {
      type: 'page',
      page: q.page,
      pageSize: q.pageSize,
      totalItems: total,
      totalPages: Math.ceil(total / q.pageSize),
    });
  }

  async detail(organizationId: string): Promise<AdminOrganizationDetail> {
    const row = UUID.test(organizationId) ? await this.repo.find(organizationId) : null;
    if (!row) throw notFound();
    const installs = await this.repo.installedModules(organizationId);
    const modules: InstalledModuleSummary[] = installs.map((i) => ({
      key: i.module.key,
      name: i.module.name,
      version: i.moduleVersion.version,
      status: lower(i.status),
    }));
    return { ...toSummary(row), createdById: row.createdById, updatedAt: row.updatedAt.toISOString(), modules };
  }

  suspend(actor: AuthPrincipal, organizationId: string, reason: string): Promise<AdminOrganizationSummary> {
    return this.change(actor, organizationId, 'SUSPENDED', reason);
  }

  reactivate(actor: AuthPrincipal, organizationId: string): Promise<AdminOrganizationSummary> {
    return this.change(actor, organizationId, 'ACTIVE');
  }

  private async change(
    actor: AuthPrincipal,
    organizationId: string,
    to: 'SUSPENDED' | 'ACTIVE',
    reason?: string,
  ): Promise<AdminOrganizationSummary> {
    if (!UUID.test(organizationId)) throw notFound();
    const row = await this.transactions.run(async (tx) => {
      const before = await this.repo.find(organizationId, tx);
      if (!before || before.status === 'DELETED') throw notFound();
      if (before.status === to)
        throw new AppException('CONFLICT', `The organization is already ${lower(to)}.`, {
          meta: { rule: `already_${lower(to)}` },
        });
      const after = await this.repo.setStatus(tx, organizationId, {
        status: to,
        suspendedAt: to === 'SUSPENDED' ? new Date() : null,
        suspendedReason: to === 'SUSPENDED' ? (reason ?? null) : null,
      });
      await this.audit.record(tx, {
        organizationId,
        actor: { type: 'PLATFORM_ADMIN', userId: actor.userId },
        action: to === 'SUSPENDED' ? 'platform.organization_suspended' : 'platform.organization_reactivated',
        resource: { type: 'organization', id: organizationId },
        metadata: { from: lower(before.status), to: lower(to), ...(reason ? { reason } : {}) },
      });
      await writeOutboxEvent<OrganizationStatusChangedEvent['type'], OrganizationStatusChangedEvent['payload']>(tx, {
        source: 'core-api',
        type: EVENT_TYPES.ORGANIZATION_STATUS_CHANGED,
        aggregateType: 'organization',
        aggregateId: organizationId,
        organizationId,
        payload: {
          organizationId,
          from: lower(before.status) as OrganizationStatus,
          to: lower(to) as OrganizationStatus,
          ...(reason ? { reason } : {}),
        },
      });
      return after;
    });
    return toSummary(row);
  }
}
