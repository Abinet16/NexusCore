/**
 * `billing.provisioning-scan` (ARCHITECTURE §7 "Org provisioning" repair, hourly): organizations created more
 * than 10 minutes ago whose core mirror `entitlements_version` is still 0 → billing `ensure` (same code as
 * the internal API, run in-process through the billing domain library) → core mirror updated to the
 * account's version. Idempotent; safe with several workers (ensure is idempotent, mirror only grows).
 */
import type { AccountProvisioningService } from '@nexuscore/billing-service/domain';
import type { CoreDbClient } from '@nexuscore/core-api/domain';
import type { Logger } from '@nexuscore/observability';

export async function provisioningScan(
  coreDb: Pick<CoreDbClient, 'organization'>,
  provisioning: Pick<AccountProvisioningService, 'ensure'>,
  logger: Logger,
  now = new Date(),
  batchSize = 100,
): Promise<{ ensured: number; failed: number }> {
  const orgs = await coreDb.organization.findMany({
    where: {
      entitlementsVersion: 0,
      status: { in: ['ACTIVE', 'SUSPENDED'] },
      createdAt: { lte: new Date(now.getTime() - 10 * 60_000) },
    },
    select: { id: true, name: true },
    orderBy: { createdAt: 'asc' },
    take: batchSize,
  });
  let ensured = 0;
  let failed = 0;
  for (const org of orgs) {
    try {
      const result = await provisioning.ensure(org.id, org.name, { type: 'system' });
      await coreDb.organization.updateMany({
        where: { id: org.id, entitlementsVersion: { lt: result.entitlementsVersion } },
        data: { entitlementsVersion: result.entitlementsVersion },
      });
      ensured++;
    } catch (error) {
      failed++;
      logger.error({ err: error, organizationId: org.id }, 'billing provisioning repair failed');
    }
  }
  if (ensured || failed) logger.info({ ensured, failed }, 'billing provisioning-scan');
  return { ensured, failed };
}
