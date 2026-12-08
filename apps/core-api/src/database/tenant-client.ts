import { TENANT_MODELS } from '@nexuscore/db-core';
import { createTenantScopedClient } from '@nexuscore/service-kit';

import type { CoreTx } from './transaction-host.js';

/**
 * `createTenantClient(db, organizationId)` (MULTI-TENANCY §4.1): `db` (Prisma client or transaction
 * client) with every tenant-owned `core` model scoped to `organizationId`.
 */
export const createTenantClient = <T extends CoreTx>(db: T, organizationId: string): T =>
  createTenantScopedClient(db, organizationId, TENANT_MODELS);
