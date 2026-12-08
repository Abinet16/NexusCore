import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';

/** Reads behind core's internal API (API-CONTRACTS §8) — every query takes the organization id explicitly. */
@Injectable()
export class OrganizationInternalRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  summary(organizationId: string): Promise<{
    id: string;
    name: string;
    slug: string;
    status: 'ACTIVE' | 'SUSPENDED' | 'DELETED';
    createdAt: Date;
    authzVersion: number;
  } | null> {
    return this.unscoped().organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true, slug: true, status: true, createdAt: true, authzVersion: true },
    });
  }

  /** Gauges measured in core: members (ACTIVE + SUSPENDED + live PENDING invitations) and installed modules. */
  async gauges(organizationId: string): Promise<{ members: number; installedModules: number }> {
    const db = this.db({ organizationId });
    const [members, invitations, installedModules] = await Promise.all([
      db.membership.count({ where: { status: { in: ['ACTIVE', 'SUSPENDED'] } } }),
      db.invitation.count({ where: { status: 'PENDING', expiresAt: { gt: new Date() } } }),
      db.moduleInstallation.count({ where: { status: { notIn: ['UNINSTALLED', 'FAILED'] } } }),
    ]);
    return { members: members + invitations, installedModules };
  }
}
