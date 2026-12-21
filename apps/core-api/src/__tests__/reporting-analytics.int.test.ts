/** P10-2 — Reporting & Analytics module end to end: install, overview (tenant-scoped), saved reports, CSV export, gating, lifecycle. */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '@nexuscore/contracts';
import reportingAnalytics from '@nexuscore/module-reporting-analytics/server';
import {
  type ModuleContext,
  PLUGIN_DB,
  PLUGIN_INSIGHTS,
  type PluginDb,
  type PluginInsights,
} from '@nexuscore/plugin-sdk/server';

import { ModuleLifecycleRunner } from '../modules/module-installations/application/module-lifecycle.runner.js';
import { unlimitedSnapshot } from './support/billing-stub.js';
import { addMember, cleanupOrgs, createOrg, systemRoleId, type TestOrg } from './support/rbac.js';
import { startCoreApi, type TestCoreApi } from './support/test-app.js';

type Err = { error: { code: string; meta?: Record<string, unknown> } };
type One<T> = { data: T };
type Report = { id: string; name: string; kind: string; rangeDays: number };
type Overview = {
  range: { days: number };
  advanced: boolean;
  members: { total: number; active: number; growth: { date: string; joined: number; total: number }[] };
  activity: { total: number; byDay: { date: string; count: number }[]; byAction: { action: string; count: number }[] };
  usage: { key: string; limit: number | null; used: number | null }[];
};

const KEY = 'reporting-analytics';
const PERM = (p: string) => `${KEY}.${p}`;
const MARKER = 'test.reporting_marker';

describe('reporting-analytics module (P10-2)', () => {
  let api: TestCoreApi;
  let runner: ModuleLifecycleRunner;
  const orgIds: string[] = [];
  let ver = 19_000;

  const entitle = async (orgId: string, opts: { module?: boolean; advanced?: boolean } = {}) => {
    const v = ++ver;
    const snap = unlimitedSnapshot(orgId, v);
    snap.features[`module.${KEY}`] = { type: 'boolean', enabled: opts.module ?? true, limit: null };
    snap.features['flag.advanced_reporting'] = { type: 'boolean', enabled: opts.advanced ?? false, limit: null };
    snap.features['limit.members'] = { type: 'limit', enabled: true, limit: 10, used: 3 };
    api.billing.set(snap);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(orgId), String(v));
  };
  const newOrg = async (label: string, opts: { advanced?: boolean; install?: boolean } = {}): Promise<TestOrg> => {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    await entitle(org.orgId, opts.advanced !== undefined ? { advanced: opts.advanced } : {});
    if (opts.install !== false) {
      expect((await org.owner.client.post(`${org.base}/modules/${KEY}/install`, {})).status).toBe(201);
      await runner.idle();
    }
    return org;
  };
  const m = (org: TestOrg, path = '') => `${org.base}/m/${KEY}${path}`;
  const mark = (orgId: string, n: number) =>
    api.prisma.auditLog.createMany({
      data: Array.from({ length: n }, () => ({ organizationId: orgId, actorType: 'SYSTEM' as const, action: MARKER })),
    });
  const csv = async (org: TestOrg, path: string, who = org.owner) => {
    const res = await fetch(`${api.base}${path}`, {
      headers: { cookie: who.client.cookieHeader, origin: api.config.APP_URL },
    });
    return {
      status: res.status,
      type: res.headers.get('content-type') ?? '',
      disposition: res.headers.get('content-disposition') ?? '',
      text: await res.text(),
    };
  };

  beforeAll(async () => {
    api = await startCoreApi({}, { manifests: [reportingAnalytics.manifest], serverModules: [reportingAnalytics] });
    runner = api.app.get(ModuleLifecycleRunner);
    // other suites' registry sync may have disabled this module (manifest not in their list); this suite's boot sync re-enabled it
  });
  afterAll(async () => {
    await api.prisma.raSavedReport.deleteMany({ where: { organizationId: { in: orgIds } } });
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  it('registry + install: permissions, default grants and navigation; member sees the entry, plain viewer does not', async () => {
    const org = await newOrg('nav');
    const ctx = await org.owner.client.get<{
      data: { navigation: { key: string; path: string }[]; modules: { key: string; status: string }[] };
    }>(`${org.base}/context`);
    expect(ctx.body.data.modules).toEqual([expect.objectContaining({ key: KEY, status: 'active' })]);
    expect(ctx.body.data.navigation).toEqual([
      expect.objectContaining({ key: `${KEY}:dashboards`, path: `/m/${KEY}/dashboards` }),
    ]);
    const perms = await api.prisma.permission.findMany({
      where: { key: { startsWith: `${KEY}.` } },
      select: { key: true },
    });
    expect(perms.map((p) => p.key).sort()).toEqual(
      ['dashboards.manage', 'dashboards.read', 'exports.create'].map(PERM).sort(),
    );
    const member = await addMember(api, org, 'ra-nav-member');
    expect(
      (await member.client.get<{ data: { navigation: { key: string }[] } }>(`${org.base}/context`)).body.data
        .navigation,
    ).toEqual([expect.objectContaining({ key: `${KEY}:dashboards` })]);
    const viewer = await addMember(api, org, 'ra-nav-viewer', ['billing_manager']);
    expect(
      (await viewer.client.get<{ data: { navigation: { key: string }[] } }>(`${org.base}/context`)).body.data
        .navigation,
    ).toEqual([]);
  });

  it('overview: this org only — activity by day/action, member growth and usage; another org sees none of it', async () => {
    const a = await newOrg('ov-a');
    const b = await newOrg('ov-b');
    await mark(a.orgId, 3);
    await addMember(api, a, 'ra-ov-member');

    const ov = await a.owner.client.get<One<Overview>>(m(a, '/overview'));
    expect(ov.status).toBe(200);
    const o = ov.body.data;
    expect(o.range.days).toBe(30);
    expect(o.advanced).toBe(false);
    expect(o.activity.byDay).toHaveLength(30);
    expect(o.activity.byAction.find((x) => x.action === MARKER)?.count).toBe(3);
    expect(o.activity.total).toBeGreaterThanOrEqual(3);
    expect(o.activity.byDay.at(-1)!.count).toBeGreaterThanOrEqual(3);
    expect(o.members).toMatchObject({ total: 2, active: 2 });
    expect(o.members.growth).toHaveLength(30);
    expect(o.members.growth.at(-1)).toMatchObject({ total: 2 });
    expect(o.members.growth.reduce((n, p) => n + p.joined, 0)).toBe(2);
    expect(o.usage).toContainEqual(expect.objectContaining({ key: 'limit.members', limit: 10, used: 3 }));

    const ob = (await b.owner.client.get<One<Overview>>(m(b, '/overview?days=7'))).body.data;
    expect(ob.range.days).toBe(7);
    expect(ob.activity.byAction.some((x) => x.action === MARKER)).toBe(false);
    expect(ob.members.total).toBe(1);
  });

  it('cross-tenant: org B cannot reach org A routes, saved reports or exports (403 / 404), lists are disjoint', async () => {
    const a = await newOrg('iso-a', { advanced: true });
    const b = await newOrg('iso-b', { advanced: true });
    const secret = (
      await a.owner.client.post<One<Report>>(m(a, '/reports'), { name: 'Secret A', kind: 'members', rangeDays: 7 })
    ).body.data;
    await b.owner.client.post(m(b, '/reports'), { name: 'B only', kind: 'usage', rangeDays: 7 });

    expect((await b.owner.client.get(m(a, '/overview'))).status).toBe(403); // not a member of A: nothing leaks
    expect((await b.owner.client.get(m(a, '/reports'))).status).toBe(403);
    expect((await b.owner.client.delete<Err>(m(b, `/reports/${secret.id}`))).status).toBe(404);
    expect((await b.owner.client.get<Err>(m(b, `/reports/${secret.id}/export`))).status).toBe(404);
    expect((await b.owner.client.get<One<Report[]>>(m(b, '/reports'))).body.data.map((r) => r.name)).toEqual([
      'B only',
    ]);
    expect(await api.prisma.raSavedReport.count({ where: { id: secret.id } })).toBe(1);
  });

  it('permissions: a member reads the overview and reports but cannot save, delete or export; a viewer without grants is denied', async () => {
    const org = await newOrg('perms', { advanced: true });
    const member = await addMember(api, org, 'ra-member');
    const viewer = await addMember(api, org, 'ra-viewer', ['billing_manager']);
    expect(await systemRoleId(api, 'billing_manager')).toBeTruthy();
    const saved = (
      await org.owner.client.post<One<Report>>(m(org, '/reports'), { name: 'R', kind: 'activity', rangeDays: 7 })
    ).body.data;

    expect((await member.client.get(m(org, '/overview'))).status).toBe(200);
    expect((await member.client.get(m(org, '/reports'))).status).toBe(200);
    for (const res of [
      await member.client.post<Err>(m(org, '/reports'), { name: 'x', kind: 'activity', rangeDays: 7 }),
      await member.client.delete<Err>(m(org, `/reports/${saved.id}`)),
      await member.client.get<Err>(m(org, '/export?kind=activity&days=7')),
      await member.client.get<Err>(m(org, `/reports/${saved.id}/export`)),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('PERMISSION_DENIED');
    }
    for (const path of ['/overview', '/reports']) expect((await viewer.client.get<Err>(m(org, path))).status).toBe(403);
  });

  it('flag.advanced_reporting: without it ranges over 30 days, long saved reports and CSV export answer ENTITLEMENT_REQUIRED; basic features keep working', async () => {
    const org = await newOrg('flag', { advanced: false });
    expect((await org.owner.client.get(m(org, '/overview?days=30'))).status).toBe(200);
    expect(
      (await org.owner.client.post(m(org, '/reports'), { name: 'ok', kind: 'activity', rangeDays: 14 })).status,
    ).toBe(201);
    for (const res of [
      await org.owner.client.get<Err>(m(org, '/overview?days=90')),
      await org.owner.client.post<Err>(m(org, '/reports'), { name: 'long', kind: 'activity', rangeDays: 90 }),
      await org.owner.client.get<Err>(m(org, '/export?kind=activity&days=7')),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toMatchObject({
        code: 'ENTITLEMENT_REQUIRED',
        meta: { feature: 'flag.advanced_reporting' },
      });
    }
    expect(await api.prisma.raSavedReport.count({ where: { organizationId: org.orgId } })).toBe(1);

    await entitle(org.orgId, { advanced: true }); // upgrade
    const ov = await org.owner.client.get<One<Overview>>(m(org, '/overview?days=90'));
    expect(ov.status).toBe(200);
    expect(ov.body.data).toMatchObject({ advanced: true, range: { days: 90 } });
    expect(
      (await org.owner.client.post(m(org, '/reports'), { name: 'long', kind: 'activity', rangeDays: 90 })).status,
    ).toBe(201);
  });

  it('saved reports + CSV export: create / list / export (text/csv, audited) / delete; the audit trail records each step', async () => {
    const org = await newOrg('csv', { advanced: true });
    await mark(org.orgId, 2);
    const created = await org.owner.client.post<One<Report>>(m(org, '/reports'), {
      name: '  Weekly   activity ',
      kind: 'activity',
      rangeDays: 7,
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ name: 'Weekly activity', kind: 'activity', rangeDays: 7 });
    const list = await org.owner.client.get<One<Report[]>>(m(org, '/reports'));
    expect(list.body.data.map((r) => r.id)).toEqual([created.body.data.id]);

    const direct = await csv(org, m(org, '/export?kind=activity&days=7'));
    expect(direct.status).toBe(200);
    expect(direct.type).toMatch(/^text\/csv/);
    expect(direct.disposition).toContain('activity-report-7d.csv');
    expect(direct.text.split('\r\n')[0]).toBe('section,label,value,limit');
    expect(direct.text).toContain(`events_by_action,${MARKER},2,`);

    const bySaved = await csv(org, m(org, `/reports/${created.body.data.id}/export`));
    expect(bySaved.status).toBe(200);
    expect(bySaved.text).toContain('events_by_day,');
    const usage = await csv(org, m(org, '/export?kind=usage&days=7'));
    expect(usage.text).toContain('usage,Members,3,10');

    expect((await org.owner.client.delete(m(org, `/reports/${created.body.data.id}`))).status).toBe(204);
    expect((await org.owner.client.get<One<Report[]>>(m(org, '/reports'))).body.data).toEqual([]);
    expect((await org.owner.client.delete<Err>(m(org, '/reports/not-a-uuid'))).status).toBe(404);

    const audits = await api.prisma.auditLog.findMany({
      where: { organizationId: org.orgId, action: { startsWith: `module.${KEY}.` } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((x) => x.action)).toEqual(
      ['report_created', 'report_exported', 'report_exported', 'report_exported', 'report_deleted'].map(
        (x) => `module.${KEY}.${x}`,
      ),
    );
  });

  it('validation: unknown fields, bad kinds and ranges are rejected before any write', async () => {
    const org = await newOrg('valid', { advanced: true });
    for (const body of [
      { name: '', kind: 'activity', rangeDays: 7 },
      { name: 'x', kind: 'nope', rangeDays: 7 },
      { name: 'x', kind: 'activity', rangeDays: 400 },
      { name: 'x', kind: 'activity', rangeDays: 7, organizationId: randomUUID() },
    ])
      expect((await org.owner.client.post(m(org, '/reports'), body)).status).toBe(400);
    expect((await org.owner.client.get(m(org, '/overview?days=0'))).status).toBe(400);
    expect((await org.owner.client.get(m(org, '/overview?days=366'))).status).toBe(400);
    expect((await org.owner.client.get(m(org, '/export?kind=zzz'))).status).toBe(400);
    expect(await api.prisma.raSavedReport.count({ where: { organizationId: org.orgId } })).toBe(0);
  });

  it('configuration: the default range comes from the module configuration (clamped to 30 days without advanced reporting)', async () => {
    const basic = await newOrg('cfg-basic', { advanced: false });
    expect(
      (
        await basic.owner.client.put(`${basic.base}/modules/${KEY}/configuration`, {
          values: { defaultDateRangeDays: 90 },
        })
      ).status,
    ).toBeLessThan(300);
    expect((await basic.owner.client.get<One<Overview>>(m(basic, '/overview'))).body.data.range.days).toBe(30);
    const adv = await newOrg('cfg-adv', { advanced: true });
    await adv.owner.client.put(`${adv.base}/modules/${KEY}/configuration`, { values: { defaultDateRangeDays: 90 } });
    expect((await adv.owner.client.get<One<Overview>>(m(adv, '/overview'))).body.data.range.days).toBe(90);
    expect(
      (await adv.owner.client.put(`${adv.base}/modules/${KEY}/configuration`, { values: { defaultDateRangeDays: 3 } }))
        .status,
    ).toBe(400);
  });

  it('lifecycle: deactivated → 403 MODULE_NOT_ACTIVE (data kept); reactivated → works; not installed → 404; module entitlement lost → 403', async () => {
    const org = await newOrg('life', { advanced: true });
    await org.owner.client.post(m(org, '/reports'), { name: 'keep', kind: 'members', rangeDays: 7 });
    expect((await org.owner.client.post(`${org.base}/modules/${KEY}/deactivate`)).status).toBeLessThan(300);
    for (const res of [
      await org.owner.client.get<Err>(m(org, '/overview')),
      await org.owner.client.post<Err>(m(org, '/reports'), { name: 'x', kind: 'members', rangeDays: 7 }),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('MODULE_NOT_ACTIVE');
    }
    expect((await org.owner.client.post(`${org.base}/modules/${KEY}/activate`)).status).toBeLessThan(300);
    expect((await org.owner.client.get<One<Report[]>>(m(org, '/reports'))).body.data).toHaveLength(1);

    const none = await newOrg('life-none', { install: false });
    expect((await none.owner.client.get<Err>(m(none, '/overview'))).status).toBe(404);

    await entitle(org.orgId, { module: false });
    expect((await org.owner.client.get<Err>(m(org, '/overview'))).body.error.code).toBe('ENTITLEMENT_REQUIRED');
  });

  it('SDK: PLUGIN_DB reaches only ra_ models of the org; PLUGIN_INSIGHTS aggregates one org and validates ranges', async () => {
    const orgA = await newOrg('sdk-a', { advanced: true });
    const orgB = await newOrg('sdk-b', { advanced: true });
    await mark(orgA.orgId, 4);
    await orgA.owner.client.post(m(orgA, '/reports'), { name: 'only A', kind: 'usage', rangeDays: 7 });
    const ctxFor = (organizationId: string, moduleKey = KEY): ModuleContext => ({
      organizationId,
      moduleKey,
      installationId: randomUUID(),
      configuration: {},
      actor: { type: 'system' },
    });

    const db =
      api.app.get<PluginDb<Record<string, unknown> & { raSavedReport: { findMany(a: object): Promise<unknown[]> } }>>(
        PLUGIN_DB,
      );
    expect(await db.tenantClient(ctxFor(orgA.orgId)).raSavedReport.findMany({})).toHaveLength(1);
    expect(await db.tenantClient(ctxFor(orgB.orgId)).raSavedReport.findMany({})).toHaveLength(0);
    for (const forbidden of ['auditLog', 'membership', 'user', 'pmProject', '$queryRaw', '$transaction'])
      expect(() => db.tenantClient(ctxFor(orgA.orgId))[forbidden]).toThrow(/PLUGIN_DB/);

    const insights = api.app.get<PluginInsights>(PLUGIN_INSIGHTS);
    const to = new Date(Date.now() + 86_400_000);
    const from = new Date(Date.now() - 7 * 86_400_000);
    const a = await insights.getActivity(ctxFor(orgA.orgId), { from, to });
    const b = await insights.getActivity(ctxFor(orgB.orgId), { from, to });
    expect(a.byAction.find((x) => x.action === MARKER)?.count).toBe(4);
    expect(b.byAction.some((x) => x.action === MARKER)).toBe(false);
    expect((await insights.getMemberStats(ctxFor(orgB.orgId), { from, to })).total).toBe(1);
    await expect(
      insights.getActivity(ctxFor(orgA.orgId), { from: new Date(Date.now() - 400 * 86_400_000), to }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(insights.getActivity(ctxFor(orgA.orgId), { from: to, to: from })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});
