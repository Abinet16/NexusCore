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

  // ---- aggregated reads for PLUGIN_INSIGHTS: explicit organization_id predicate on every query, and run under the
  // organization's RLS context (the raw SQL below is not rewritten by the tenant client) -------------------

  async auditCountsByDay(organizationId: string, from: Date, to: Date): Promise<{ date: string; count: number }[]> {
    const rows = await this.db({ organizationId }).$queryRaw<{ day: string; n: bigint }[]>`
      SELECT to_char(date_trunc('day', created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, COUNT(*) AS n
      FROM audit_logs
      WHERE organization_id = ${organizationId}::uuid AND created_at >= ${from} AND created_at < ${to}
      GROUP BY 1 ORDER BY 1`;
    return rows.map((r) => ({ date: r.day, count: Number(r.n) }));
  }

  async auditCountsByAction(
    organizationId: string,
    from: Date,
    to: Date,
    limit: number,
  ): Promise<{ action: string; count: number }[]> {
    const rows = await this.db({ organizationId }).$queryRaw<{ action: string; n: bigint }[]>`
      SELECT action, COUNT(*) AS n
      FROM audit_logs
      WHERE organization_id = ${organizationId}::uuid AND created_at >= ${from} AND created_at < ${to}
      GROUP BY action ORDER BY n DESC, action ASC LIMIT ${limit}`;
    return rows.map((r) => ({ action: r.action, count: Number(r.n) }));
  }

  async membershipCountsByStatus(organizationId: string): Promise<Map<string, number>> {
    const rows = await this.db({ organizationId }).membership.groupBy({
      by: ['status'],
      where: { organizationId },
      _count: { _all: true },
    });
    return new Map(rows.map((r) => [r.status as string, r._count._all]));
  }

  async membershipJoinsByDay(organizationId: string, from: Date, to: Date): Promise<{ date: string; count: number }[]> {
    const rows = await this.db({ organizationId }).$queryRaw<{ day: string; n: bigint }[]>`
      SELECT to_char(date_trunc('day', joined_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, COUNT(*) AS n
      FROM memberships
      WHERE organization_id = ${organizationId}::uuid AND joined_at >= ${from} AND joined_at < ${to}
      GROUP BY 1 ORDER BY 1`;
    return rows.map((r) => ({ date: r.day, count: Number(r.n) }));
  }
}
