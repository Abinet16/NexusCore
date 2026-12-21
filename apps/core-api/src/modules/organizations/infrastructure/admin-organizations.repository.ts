import { Injectable } from '@nestjs/common';
import type { AdminListOrganizationsQuery } from '@nexuscore/contracts';
import type { OrganizationStatus, Prisma } from '@nexuscore/db-core';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

const ADMIN_ORG_SELECT = {
  id: true,
  name: true,
  slug: true,
  logoUrl: true,
  status: true,
  suspendedAt: true,
  suspendedReason: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { memberships: { where: { status: { in: ['ACTIVE', 'SUSPENDED'] } } } } },
} satisfies Prisma.OrganizationSelect;

export type AdminOrganizationRow = Prisma.OrganizationGetPayload<{ select: typeof ADMIN_ORG_SELECT }>;

const ORDER: Record<AdminListOrganizationsQuery['sort'], Prisma.OrganizationOrderByWithRelationInput[]> = {
  createdAt: [{ createdAt: 'asc' }, { id: 'asc' }],
  '-createdAt': [{ createdAt: 'desc' }, { id: 'desc' }],
  name: [{ name: 'asc' }, { id: 'asc' }],
  '-name': [{ name: 'desc' }, { id: 'desc' }],
};

/** Platform-admin reads/writes of `organizations` (the tenant anchor; cross-tenant by design, platform role enforced upstream). */
@Injectable()
export class AdminOrganizationsRepository extends TenantRepository {
  constructor(private readonly prismaService: PrismaService) {
    super(prismaService);
  }

  async list(q: AdminListOrganizationsQuery): Promise<{ rows: AdminOrganizationRow[]; total: number }> {
    const where: Prisma.OrganizationWhereInput = {
      ...(q.status ? { status: q.status.toUpperCase() as OrganizationStatus } : {}),
      ...(q.q
        ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { slug: { contains: q.q, mode: 'insensitive' } }] }
        : {}),
    };
    const db = this.unscoped();
    const [rows, total] = await Promise.all([
      db.organization.findMany({
        where,
        orderBy: ORDER[q.sort],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        select: ADMIN_ORG_SELECT,
      }),
      db.organization.count({ where }),
    ]);
    return { rows, total };
  }

  find(organizationId: string, tx?: CoreTx): Promise<AdminOrganizationRow | null> {
    return this.unscoped(tx).organization.findUnique({ where: { id: organizationId }, select: ADMIN_ORG_SELECT });
  }

  installedModules(organizationId: string) {
    return this.db({ organizationId }).moduleInstallation.findMany({
      where: { organizationId, status: { not: 'UNINSTALLED' } },
      orderBy: { createdAt: 'asc' },
      select: {
        status: true,
        module: { select: { key: true, name: true } },
        moduleVersion: { select: { version: true } },
      },
    });
  }

  setStatus(
    tx: CoreTx,
    organizationId: string,
    data: { status: OrganizationStatus; suspendedAt: Date | null; suspendedReason: string | null },
  ): Promise<AdminOrganizationRow> {
    return tx.organization.update({ where: { id: organizationId }, data, select: ADMIN_ORG_SELECT });
  }
}
