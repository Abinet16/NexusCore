import 'reflect-metadata';

import type {
  ModuleContext,
  PluginAudit,
  PluginEntitlements,
  PluginInsights,
  PluginSettings,
} from '@nexuscore/plugin-sdk/server';

import { MAX_SAVED_REPORTS, ReportsService } from '../server/application/reports.service';
import type { SavedReportRow } from '../server/infrastructure/ra-client';
import type { ReportsRepository } from '../server/infrastructure/reports.repository';

const ctx: ModuleContext = {
  organizationId: 'org-1',
  moduleKey: 'reporting-analytics',
  installationId: 'i1',
  configuration: {},
  actor: { type: 'user', userId: 'u1' },
};
const NOW = new Date('2026-12-21T10:00:00Z');
const savedRow = (over: Partial<SavedReportRow> = {}): SavedReportRow => ({
  id: 'r1',
  organizationId: 'org-1',
  name: 'Weekly',
  kind: 'activity',
  rangeDays: 7,
  createdById: 'u1',
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});

function setup(opts: { advanced: boolean; saved?: number; config?: Record<string, unknown> }) {
  const repo = {
    list: jest.fn(async () => [savedRow()]),
    find: jest.fn(async (_c: ModuleContext, id: string) => (id === 'r1' ? savedRow() : null)),
    count: jest.fn(async () => opts.saved ?? 0),
    create: jest.fn(async (_c: ModuleContext, d: Record<string, unknown>) => savedRow(d as Partial<SavedReportRow>)),
    delete: jest.fn(async () => savedRow()),
  };
  const audit: PluginAudit = { record: jest.fn(async () => undefined) };
  const entitlements = {
    getSnapshot: jest.fn(async () => ({
      'flag.advanced_reporting': { enabled: opts.advanced, limit: null },
      'limit.members': { enabled: true, limit: 10, used: 4 },
    })),
    assertFeature: jest.fn(async (_c: ModuleContext, key: string) => {
      if (!opts.advanced && key === 'flag.advanced_reporting')
        throw Object.assign(new Error('ENT'), { code: 'ENTITLEMENT_REQUIRED' });
    }),
  } as unknown as PluginEntitlements;
  const insights: PluginInsights = {
    getActivity: jest.fn(async () => ({
      total: 3,
      byDay: [{ date: '2026-12-21', count: 3 }],
      byAction: [{ action: 'members.invited', count: 3 }],
    })),
    getMemberStats: jest.fn(async () => ({
      total: 5,
      active: 4,
      suspended: 1,
      joinedByDay: [{ date: '2026-12-21', count: 2 }],
    })),
  };
  const settings = { getConfiguration: jest.fn(async () => opts.config ?? {}) } as unknown as PluginSettings;
  const service = new ReportsService(repo as unknown as ReportsRepository, audit, entitlements, insights, settings);
  return { service, repo, audit, entitlements, insights };
}

describe('ReportsService.overview', () => {
  it('basic plan: 30-day default, member growth, activity and usage; no feature check needed', async () => {
    const { service, entitlements, insights } = setup({ advanced: false });
    const o = await service.overview(ctx, undefined, NOW);
    expect(o.advanced).toBe(false);
    expect(o.range.days).toBe(30);
    expect(o.activity.byDay).toHaveLength(30);
    expect(o.members.growth.at(-1)).toEqual({ date: '2026-12-21', joined: 2, total: 5 });
    expect(o.members.growth.at(-2)).toMatchObject({ total: 3 });
    expect(o.usage).toEqual([{ key: 'limit.members', name: 'Members', limit: 10, used: 4, percent: 40 }]);
    expect(entitlements.assertFeature).not.toHaveBeenCalled();
    expect(insights.getActivity).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ to: new Date('2026-12-22T00:00:00Z') }),
    );
  });

  it('a configured default over 30 days is clamped without advanced reporting, honoured with it', async () => {
    expect(
      (await setup({ advanced: false, config: { defaultDateRangeDays: 90 } }).service.overview(ctx, undefined, NOW))
        .range.days,
    ).toBe(30);
    expect(
      (await setup({ advanced: true, config: { defaultDateRangeDays: 90 } }).service.overview(ctx, undefined, NOW))
        .range.days,
    ).toBe(90);
  });

  it('ranges over 30 days require flag.advanced_reporting (ENTITLEMENT_REQUIRED) and read nothing', async () => {
    const { service, insights } = setup({ advanced: false });
    await expect(service.overview(ctx, 90, NOW)).rejects.toMatchObject({ code: 'ENTITLEMENT_REQUIRED' });
    expect(insights.getActivity).not.toHaveBeenCalled();
    await expect(setup({ advanced: true }).service.overview(ctx, 90, NOW)).resolves.toMatchObject({
      range: { days: 90 },
      advanced: true,
    });
  });
});

describe('ReportsService saved reports', () => {
  it('creates (normalised name, audit), lists, deletes (audit); unknown id is NOT_FOUND', async () => {
    const { service, repo, audit } = setup({ advanced: false });
    const created = await service.createReport(ctx, { name: 'My   weekly', kind: 'members', rangeDays: 7 });
    expect(repo.create).toHaveBeenCalledWith(ctx, {
      name: 'My weekly',
      kind: 'members',
      rangeDays: 7,
      createdById: 'u1',
    });
    expect(created).toMatchObject({ kind: 'members', rangeDays: 7 });
    expect(audit.record).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ action: 'reporting-analytics.report_created' }),
    );
    expect(await service.listReports(ctx)).toHaveLength(1);
    await service.deleteReport(ctx, 'r1');
    expect(audit.record).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ action: 'reporting-analytics.report_deleted', resourceId: 'r1' }),
    );
    await expect(service.deleteReport(ctx, 'other')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('ranges over 30 days are gated; the per-organization cap is enforced', async () => {
    const basic = setup({ advanced: false });
    await expect(basic.service.createReport(ctx, { name: 'x', kind: 'usage', rangeDays: 90 })).rejects.toMatchObject({
      code: 'ENTITLEMENT_REQUIRED',
    });
    expect(basic.repo.create).not.toHaveBeenCalled();
    const full = setup({ advanced: true, saved: MAX_SAVED_REPORTS });
    await expect(full.service.createReport(ctx, { name: 'x', kind: 'usage', rangeDays: 90 })).rejects.toMatchObject({
      code: 'BUSINESS_RULE_VIOLATION',
    });
  });
});

describe('ReportsService export', () => {
  it('needs flag.advanced_reporting', async () => {
    const { service, audit } = setup({ advanced: false });
    await expect(service.exportCsv(ctx, 'activity', 30, undefined, NOW)).rejects.toMatchObject({
      code: 'ENTITLEMENT_REQUIRED',
    });
    expect(audit.record).not.toHaveBeenCalled();
  });

  it('builds the CSV of each kind and audits the export', async () => {
    const { service, audit } = setup({ advanced: true });
    const a = await service.exportCsv(ctx, 'activity', 7, undefined, NOW);
    expect(a.filename).toBe('activity-report-7d.csv');
    expect(a.csv).toContain('events_by_day,2026-12-21,3');
    expect(a.csv).toContain('events_by_action,members.invited,3');
    const m = await service.exportCsv(ctx, 'members', 7, undefined, NOW);
    expect(m.csv).toContain('members,active,4,');
    expect(m.csv).toContain('members_joined_by_day,2026-12-21,2');
    const u = await service.exportCsv(ctx, 'usage', 7, undefined, NOW);
    expect(u.csv).toContain('usage,Members,4,10');
    expect(audit.record).toHaveBeenCalledTimes(3);
    expect(audit.record).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({
        action: 'reporting-analytics.report_exported',
        metadata: expect.objectContaining({ kind: 'usage' }),
      }),
    );
  });

  it('exports a saved report by id', async () => {
    const { service } = setup({ advanced: true });
    expect((await service.exportSaved(ctx, 'r1')).filename).toBe('activity-report-7d.csv');
    await expect(service.exportSaved(ctx, 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
