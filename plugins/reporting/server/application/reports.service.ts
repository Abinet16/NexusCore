import { Inject, Injectable } from '@nestjs/common';
import {
  type ModuleContext,
  PLUGIN_AUDIT,
  PLUGIN_ENTITLEMENTS,
  PLUGIN_INSIGHTS,
  PLUGIN_SETTINGS,
  type PluginAudit,
  type PluginEntitlements,
  type PluginInsights,
  type PluginSettings,
} from '@nexuscore/plugin-sdk/server';
import { AppException } from '@nexuscore/service-kit';

import { FLAG_ADVANCED_REPORTING, type ReportKind } from '../../shared/constants.js';
import type { OverviewView, SavedReportView } from '../../shared/types.js';
import {
  buildCsv,
  type CsvRow,
  defaultDays,
  fillDays,
  growthSeries,
  needsAdvanced,
  resolveRange,
  usageRows,
} from '../domain/rules.js';
import type { CreateReportInput } from '../dto/schemas.js';
import type { SavedReportRow } from '../infrastructure/ra-client.js';
import { ReportsRepository } from '../infrastructure/reports.repository.js';

const RESOURCE_REPORT = 'reporting-analytics.report';
export const MAX_SAVED_REPORTS = 50;
const notFound = () => new AppException('NOT_FOUND', 'The requested resource was not found.');

const toView = (r: SavedReportRow): SavedReportView => ({
  id: r.id,
  name: r.name,
  kind: r.kind as ReportKind,
  rangeDays: r.rangeDays,
  createdById: r.createdById,
  createdAt: r.createdAt.toISOString(),
});

/**
 * Reporting use cases. Data comes only from SDK read services (PLUGIN_INSIGHTS: audit activity and membership aggregates
 * of the calling org; PLUGIN_ENTITLEMENTS: plan usage; PLUGIN_SETTINGS: configuration) plus the module's own `ra_` tables
 * through PLUGIN_DB. Tenant isolation comes from those services (the org is the request's, never a parameter).
 * Authorization (`@RequirePermissions`) is enforced by the host guards on the controller; `flag.advanced_reporting`
 * (ranges over 30 days, CSV export) is checked here with `assertFeature` (fail closed → ENTITLEMENT_REQUIRED).
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(ReportsRepository) private readonly repo: ReportsRepository,
    @Inject(PLUGIN_AUDIT) private readonly audit: PluginAudit,
    @Inject(PLUGIN_ENTITLEMENTS) private readonly entitlements: PluginEntitlements,
    @Inject(PLUGIN_INSIGHTS) private readonly insights: PluginInsights,
    @Inject(PLUGIN_SETTINGS) private readonly settings: PluginSettings,
  ) {}

  async overview(ctx: ModuleContext, requestedDays: number | undefined, now = new Date()): Promise<OverviewView> {
    const snapshot = await this.entitlements.getSnapshot(ctx);
    const advanced = snapshot[FLAG_ADVANCED_REPORTING]?.enabled === true;
    const config = await this.settings.getConfiguration(ctx);
    const days = requestedDays ?? defaultDays(config, advanced);
    if (needsAdvanced(days)) await this.entitlements.assertFeature(ctx, FLAG_ADVANCED_REPORTING);
    const range = resolveRange(days, now);
    const [activity, members] = await Promise.all([
      this.insights.getActivity(ctx, range),
      this.insights.getMemberStats(ctx, range),
    ]);
    const joined = fillDays(range, members.joinedByDay);
    return {
      range: { from: range.from.toISOString(), to: range.to.toISOString(), days: range.days },
      advanced,
      members: {
        total: members.total,
        active: members.active,
        suspended: members.suspended,
        growth: growthSeries(members.total, joined),
      },
      activity: { total: activity.total, byDay: fillDays(range, activity.byDay), byAction: activity.byAction },
      usage: usageRows(snapshot),
    };
  }

  // ---- saved reports ---------------------------------------------------------------------------

  async listReports(ctx: ModuleContext): Promise<SavedReportView[]> {
    return (await this.repo.list(ctx, MAX_SAVED_REPORTS)).map(toView);
  }

  async createReport(ctx: ModuleContext, input: CreateReportInput): Promise<SavedReportView> {
    if (needsAdvanced(input.rangeDays)) await this.entitlements.assertFeature(ctx, FLAG_ADVANCED_REPORTING);
    if ((await this.repo.count(ctx)) >= MAX_SAVED_REPORTS)
      throw new AppException(
        'BUSINESS_RULE_VIOLATION',
        `An organization can keep at most ${MAX_SAVED_REPORTS} saved reports.`,
      );
    const row = await this.repo.create(ctx, {
      name: input.name.replace(/\s+/g, ' '),
      kind: input.kind,
      rangeDays: input.rangeDays,
      createdById: ctx.actor.userId!,
    });
    await this.audit.record(ctx, {
      action: 'reporting-analytics.report_created',
      resourceType: RESOURCE_REPORT,
      resourceId: row.id,
      metadata: { name: row.name, kind: row.kind, rangeDays: row.rangeDays },
    });
    return toView(row);
  }

  async deleteReport(ctx: ModuleContext, id: string): Promise<void> {
    const row = await this.repo.find(ctx, id);
    if (!row) throw notFound();
    await this.repo.delete(ctx, id);
    await this.audit.record(ctx, {
      action: 'reporting-analytics.report_deleted',
      resourceType: RESOURCE_REPORT,
      resourceId: id,
      metadata: { name: row.name },
    });
  }

  // ---- export ----------------------------------------------------------------------------------

  /** CSV of a saved report (its kind and window). */
  async exportSaved(ctx: ModuleContext, id: string): Promise<{ filename: string; csv: string }> {
    const row = await this.repo.find(ctx, id);
    if (!row) throw notFound();
    return this.exportCsv(ctx, row.kind as ReportKind, row.rangeDays, id);
  }

  /** Synchronous, size-capped CSV of one report kind over the last `days` days. Needs `flag.advanced_reporting`. */
  async exportCsv(
    ctx: ModuleContext,
    kind: ReportKind,
    days: number,
    reportId?: string,
    now = new Date(),
  ): Promise<{ filename: string; csv: string }> {
    await this.entitlements.assertFeature(ctx, FLAG_ADVANCED_REPORTING);
    const range = resolveRange(days, now);
    const rows: CsvRow[] = [];
    if (kind === 'activity') {
      const a = await this.insights.getActivity(ctx, range);
      for (const d of fillDays(range, a.byDay)) rows.push({ section: 'events_by_day', label: d.date, value: d.count });
      for (const x of a.byAction) rows.push({ section: 'events_by_action', label: x.action, value: x.count });
    } else if (kind === 'members') {
      const m = await this.insights.getMemberStats(ctx, range);
      rows.push(
        { section: 'members', label: 'total', value: m.total },
        { section: 'members', label: 'active', value: m.active },
        { section: 'members', label: 'suspended', value: m.suspended },
      );
      for (const g of growthSeries(m.total, fillDays(range, m.joinedByDay)))
        rows.push({ section: 'members_joined_by_day', label: g.date, value: g.joined });
    } else {
      for (const u of usageRows(await this.entitlements.getSnapshot(ctx)))
        rows.push({ section: 'usage', label: u.name, value: u.used, limit: u.limit });
    }
    const csv = buildCsv(rows);
    if (csv === null) throw new AppException('BUSINESS_RULE_VIOLATION', 'The report is too large to export.');
    await this.audit.record(ctx, {
      action: 'reporting-analytics.report_exported',
      resourceType: RESOURCE_REPORT,
      resourceId: reportId ?? ctx.installationId,
      metadata: { kind, days: range.days, rows: rows.length },
    });
    return { filename: `${kind}-report-${range.days}d.csv`, csv };
  }
}
