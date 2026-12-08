/**
 * core-side data of entitlement enforcement (BILLING §6.3): the `organizations.entitlements_version` mirror,
 * the per-(org, feature) advisory lock and the `limit.members` seat gauge (ACTIVE memberships + live PENDING
 * invitations, BILLING §6.1) — counted in core, inside the creating transaction, under the lock.
 */
import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../../database/prisma.service.js';
import { TenantRepository } from '../../../database/tenant.repository.js';
import type { CoreTx } from '../../../database/transaction-host.js';

@Injectable()
export class EntitlementsRepository extends TenantRepository {
  constructor(prisma: PrismaService) {
    super(prisma);
  }

  async mirrorVersion(organizationId: string): Promise<number> {
    const org = await this.unscoped().organization.findUnique({
      where: { id: organizationId },
      select: { entitlementsVersion: true },
    });
    return org?.entitlementsVersion ?? 0;
  }

  /** `pg_advisory_xact_lock(hashtext('limit:'||orgId||':'||key))` — held until the transaction ends. */
  async lockLimit(tx: CoreTx, organizationId: string, featureKey: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`limit:${organizationId}:${featureKey}`}))`;
  }

  /** limit.members gauge: ACTIVE memberships + PENDING, unexpired invitations. */
  async memberSeats(tx: CoreTx | undefined, organizationId: string, now = new Date()): Promise<number> {
    const db = this.db({ organizationId }, tx);
    const [members, invitations] = await Promise.all([
      db.membership.count({ where: { status: 'ACTIVE' } }),
      db.invitation.count({ where: { status: 'PENDING', expiresAt: { gt: now } } }),
    ]);
    return members + invitations;
  }
}
