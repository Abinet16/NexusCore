import { TENANT_MODELS } from '@nexuscore/db-billing';
import { createSystemClient, createTenantScopedClient } from '@nexuscore/service-kit';

import type { BillingDbTransaction } from '../domain/billing-event-handler.js';

/**
 * `createTenantClient(db, organizationId)` (MULTI-TENANCY §4.1): `db` (Prisma client or transaction
 * client) with every tenant-owned `billing` model scoped to `organizationId`, and every operation run under
 * that organization's Postgres RLS context (§8).
 */
export const createTenantClient = <T extends BillingDbTransaction>(db: T, organizationId: string): T =>
  createTenantScopedClient(db, organizationId, TENANT_MODELS, { rls: true });

/**
 * SYSTEM client (MULTI-TENANCY §8.3): `db` with the RLS bypass set. `BILLING_DB` is a system client — the
 * billing repositories' unscoped reads (admin lists, webhook correlation by provider reference, renewal and
 * trial scans, usage rollups, the worker's handlers) cross tenants by design; tenant-bound work goes through
 * {@link createTenantClient}, which unwraps the system client and applies the organization context instead.
 */
export const createBillingSystemClient = <T extends BillingDbTransaction>(db: T): T => createSystemClient(db);
