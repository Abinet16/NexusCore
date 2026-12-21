import { TENANT_MODELS } from '@nexuscore/db-core';
import { createSystemClient, createTenantScopedClient } from '@nexuscore/service-kit';

import type { CoreTx } from './transaction-host.js';

/**
 * `createTenantClient(db, organizationId)` (MULTI-TENANCY §4.1): `db` (Prisma client or transaction
 * client) with every tenant-owned `core` model scoped to `organizationId`, and every operation run under
 * that organization's Postgres RLS context (§8).
 */
export const createTenantClient = <T extends CoreTx>(db: T, organizationId: string): T =>
  createTenantScopedClient(db, organizationId, TENANT_MODELS, { rls: true });

/**
 * SYSTEM client (MULTI-TENANCY §8.3): `db` with the RLS bypass set for tenant-owned `core` models and raw
 * SQL. Only for the reviewed system paths (admin lists, token/invite lookups before a tenant is known,
 * worker jobs, event handlers, tests' fixtures) — request code uses {@link createTenantClient}.
 */
export const createCoreSystemClient = <T extends CoreTx>(db: T): T => createSystemClient(db);
