import { TENANT_MODELS } from '@nexuscore/db-billing';
import { createTenantScopedClient } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../domain/billing-event-handler.js';

/**
 * `createTenantClient(db, organizationId)` (MULTI-TENANCY §4.1): `db` (Prisma client or transaction
 * client) with every tenant-owned `billing` model scoped to `organizationId`.
 */
export const createTenantClient = <T extends BillingDbTransaction>(db: T, organizationId: string): T =>
  createTenantScopedClient(db, organizationId, TENANT_MODELS);
