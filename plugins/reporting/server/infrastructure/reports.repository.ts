import { Inject, Injectable } from '@nestjs/common';
import { type ModuleContext, PLUGIN_DB, type PluginDb } from '@nexuscore/plugin-sdk/server';

import type { RaClient, SavedReportRow } from './ra-client.js';

/**
 * Data access through PLUGIN_DB: a tenant-scoped client (reads filtered by, writes stamped with, the request's
 * organization) restricted to the `ra_` tables. A row of another organization behaves like a missing row.
 */
@Injectable()
export class ReportsRepository {
  constructor(@Inject(PLUGIN_DB) private readonly pluginDb: PluginDb<RaClient>) {}

  private db(ctx: ModuleContext) {
    return this.pluginDb.tenantClient(ctx).raSavedReport;
  }

  list(ctx: ModuleContext, take: number): Promise<SavedReportRow[]> {
    return this.db(ctx).findMany({ orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take });
  }

  find(ctx: ModuleContext, id: string): Promise<SavedReportRow | null> {
    return this.db(ctx).findFirst({ where: { id } });
  }

  count(ctx: ModuleContext): Promise<number> {
    return this.db(ctx).count();
  }

  create(
    ctx: ModuleContext,
    data: { name: string; kind: string; rangeDays: number; createdById: string },
  ): Promise<SavedReportRow> {
    return this.db(ctx).create({ data: { ...data, organizationId: ctx.organizationId } });
  }

  delete(ctx: ModuleContext, id: string): Promise<SavedReportRow> {
    return this.db(ctx).delete({ where: { id } });
  }
}
