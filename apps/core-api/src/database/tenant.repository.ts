import type { TenantContext } from '@nexuscore/contracts';

import type { PrismaService } from './prisma.service.js';
import { createCoreSystemClient, createTenantClient } from './tenant-client.js';
import type { CoreTx } from './transaction-host.js';

/**
 * Base class of every repository that touches tenant-owned `core` tables (MULTI-TENANCY §4.2).
 * Subclasses reach the database only through {@link db}, which returns the caller's transaction (or the
 * shared client) wrapped by the tenant-scoped client — queries on tenant models are filtered by, and
 * writes stamped with, `ctx.organizationId`.
 */
export abstract class TenantRepository {
  protected constructor(private readonly prisma: PrismaService) {}

  protected db(ctx: Pick<TenantContext, 'organizationId'>, tx?: CoreTx): CoreTx {
    return createTenantClient(tx ?? this.prisma, ctx.organizationId);
  }

  /**
   * Unscoped access for global/hybrid models (users, organizations, roles) and for the platform paths that
   * legitimately cross tenants (admin lists, invitation-token lookup, registry/installation scans) — callers
   * filter explicitly. Tenant-owned tables are reached with the RLS bypass set (MULTI-TENANCY §8.3).
   */
  protected unscoped(tx?: CoreTx): CoreTx {
    return createCoreSystemClient(tx ?? this.prisma);
  }
}
