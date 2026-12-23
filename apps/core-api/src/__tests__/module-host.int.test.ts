/** P8-4 — module route host, ModuleActiveGuard, SDK service tokens and /context navigation. */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '@nexuscore/contracts';

import { unlimitedSnapshot } from './support/billing-stub.js';
import { fixtureServerModule } from './support/module-fixtures.js';
import { ModuleLifecycleRunner } from '../modules/module-installations/application/module-lifecycle.runner.js';
import { addMember, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import { AppModule } from '../app.module.js';
import { silentLogger, startCoreApi, type TestCoreApi } from './support/test-app.js';

type Err = { error: { code: string } };
type Ctx = { data: { modules: { key: string; status: string }[]; navigation: { key: string; path: string }[] } };

describe('module route host (P8-4)', () => {
  const id = `host-${randomUUID().slice(0, 8)}`;
  const mod = fixtureServerModule(id);
  let api: TestCoreApi;
  let runner: ModuleLifecycleRunner;
  const orgIds: string[] = [];
  let ver = 5000;

  const entitle = async (orgId: string, on: boolean) => {
    const v = ++ver;
    const snap = unlimitedSnapshot(orgId, v);
    if (on) snap.features[`module.${id}`] = { type: 'boolean', enabled: true, limit: null };
    api.billing.set(snap);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(orgId), String(v));
  };
  const newOrg = async (label: string): Promise<TestOrg> => {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    await entitle(org.orgId, true);
    return org;
  };
  const install = async (org: TestOrg) => {
    expect((await org.owner.client.post(`${org.base}/modules/${id}/install`, {})).status).toBe(201);
    await runner.idle();
  };
  const items = (org: TestOrg) => `${org.base}/m/${id}/items`;
  const ctx = async (org: TestOrg, who = org.owner) => (await who.client.get<Ctx>(`${org.base}/context`)).body.data;

  beforeAll(async () => {
    api = await startCoreApi({}, { manifests: [mod.manifest], serverModules: [mod] });
    runner = api.app.get(ModuleLifecycleRunner);
  });
  afterAll(async () => {
    const mods = await api.prisma.module.findMany({ where: { key: id }, select: { id: true } });
    const ids = mods.map((m) => m.id);
    await api.prisma.moduleInstallation.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.rolePermission.deleteMany({ where: { permission: { moduleId: { in: ids } } } });
    await api.prisma.permission.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.moduleVersion.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.module.deleteMany({ where: { id: { in: ids } } });
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  it('not installed → 404 (also in another org where it is not installed); nav empty', async () => {
    const org = await newOrg('none');
    const res = await org.owner.client.get<Err>(items(org));
    expect(res.status).toBe(404);
    expect((await ctx(org)).navigation).toEqual([]);
  });

  it('active: routes work, permission enforced, audit row namespaced, nav appears; other org stays 404', async () => {
    const org = await newOrg('active');
    const other = await newOrg('other');
    await install(org);

    const get = await org.owner.client.get<{
      data: { moduleKey: string; organizationId: string; coreModelBlocked: boolean };
    }>(items(org));
    expect(get.status).toBe(200);
    expect(get.body.data).toMatchObject({ moduleKey: id, organizationId: org.orgId, coreModelBlocked: true });

    const post = await org.owner.client.post(items(org), { name: 'x' });
    expect(post.status).toBe(201);
    const row = await api.prisma.auditLog.findFirstOrThrow({
      where: { organizationId: org.orgId, action: { startsWith: 'module.' } },
      orderBy: { createdAt: 'desc' },
    });
    expect(row.action).toBe(`module.${id}.item_created`);

    // member: read granted by default, write is not
    const member = await addMember(api, org, 'host-member', ['member']);
    expect((await member.client.get(items(org))).status).toBe(200);
    const denied = await member.client.post<Err>(items(org), {});
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('PERMISSION_DENIED');

    const c = await ctx(org, member);
    expect(c.modules).toEqual([expect.objectContaining({ key: id, status: 'active' })]);
    expect(c.navigation).toEqual([expect.objectContaining({ key: `${id}:items`, path: `/m/${id}/items` })]);

    expect((await other.owner.client.get(items(other))).status).toBe(404);
    expect((await other.owner.client.get(items(org))).status).toBe(403); // not a member of org
  });

  it('deactivated → 403 MODULE_NOT_ACTIVE and nav disappears immediately; entitlement lost → 403', async () => {
    const org = await newOrg('deact');
    await install(org);
    expect((await ctx(org)).navigation).toHaveLength(1);
    expect((await org.owner.client.post(`${org.base}/modules/${id}/deactivate`)).status).toBeLessThan(300);
    const res = await org.owner.client.get<Err>(items(org));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MODULE_NOT_ACTIVE');
    const c = await ctx(org);
    expect(c.navigation).toEqual([]);
    expect(c.modules[0]).toMatchObject({ key: id, status: 'inactive' });

    const org2 = await newOrg('lost');
    await install(org2);
    await entitle(org2.orgId, false);
    const lost = await org2.owner.client.get<Err>(items(org2));
    expect(lost.status).toBe(403);
    expect(lost.body.error.code).toBe('ENTITLEMENT_REQUIRED');
  });

  it('startup fails for a module route without permission metadata', () => {
    const bad = fixtureServerModule(`bad-${randomUUID().slice(0, 8)}`, { undeclared: true });
    expect(() => AppModule.forRoot(api.config, silentLogger, { serverModules: [bad] })).toThrow(
      /no @RequirePermissions/,
    );
  });
});
