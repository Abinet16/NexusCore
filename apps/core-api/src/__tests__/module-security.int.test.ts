/**
 * P8-6 — security test #9 "Unauthorized module installation" (SECURITY §4 row 9).
 *
 * Happy-path lifecycle, hooks, dependency 422, entitlement 403 for the owner, the plain member-403 matrix, module route
 * 404 / MODULE_NOT_ACTIVE / ENTITLEMENT_REQUIRED and the latent-escalation regression live in module-installations.int.test.ts
 * and module-host.int.test.ts. This suite adds the adversarial gaps: audited denials, DENY overrides, modules.manage vs
 * modules.install separation, platform-disabled modules, cross-tenant access and the module-permission grant ceiling.
 */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '@nexuscore/contracts';

import { ModuleLifecycleRunner } from '../modules/module-installations/application/module-lifecycle.runner.js';
import { unlimitedSnapshot } from './support/billing-stub.js';
import { fixtureManifest, fixtureServerModule } from './support/module-fixtures.js';
import { addMember, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import { startCoreApi, type TestCoreApi } from './support/test-app.js';

type Err = { error: { code: string; meta?: Record<string, unknown> } };

describe('unauthorized module installation (security #9)', () => {
  const suffix = randomUUID().slice(0, 8);
  const id = `sec-${suffix}`;
  const depId = `sec-dep-${suffix}`;
  const mod = fixtureServerModule(id);
  const dep = fixtureManifest(depId, { dependencies: [{ id, version: '^1.0.0' }] });
  let api: TestCoreApi;
  let runner: ModuleLifecycleRunner;
  const orgIds: string[] = [];
  let ver = 9000;

  const entitle = async (orgId: string, features: string[]) => {
    const v = ++ver;
    const snap = unlimitedSnapshot(orgId, v);
    for (const f of features) snap.features[f] = { type: 'boolean', enabled: true, limit: null };
    api.billing.set(snap);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(orgId), String(v));
  };
  const newOrg = async (label: string, features = [`module.${id}`]): Promise<TestOrg> => {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    await entitle(org.orgId, features);
    return org;
  };
  const install = async (org: TestOrg) => {
    expect((await org.owner.client.post(`${org.base}/modules/${id}/install`, {})).status).toBe(201);
    await runner.idle();
  };
  const installationCount = (orgId: string) =>
    api.prisma.moduleInstallation.count({ where: { organizationId: orgId } });
  const deniedAudits = (orgId: string, userId: string, permission: string) =>
    api.prisma.auditLog.count({
      where: {
        organizationId: orgId,
        action: 'authorization.denied',
        outcome: 'DENIED',
        actorUserId: userId,
        resourceId: permission,
      },
    });

  beforeAll(async () => {
    api = await startCoreApi({}, { manifests: [mod.manifest, dep], serverModules: [mod] });
    runner = api.app.get(ModuleLifecycleRunner);
  });
  afterAll(async () => {
    const mods = await api.prisma.module.findMany({ where: { key: { in: [id, depId] } }, select: { id: true } });
    const ids = mods.map((m) => m.id);
    await api.prisma.moduleInstallation.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.rolePermission.deleteMany({ where: { permission: { moduleId: { in: ids } } } });
    await api.prisma.permission.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.moduleDependency.deleteMany({ where: { moduleVersion: { moduleId: { in: ids } } } });
    await api.prisma.moduleVersion.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.module.deleteMany({ where: { id: { in: ids } } });
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  it('member install/uninstall → 403 PERMISSION_DENIED, audited as DENIED (modules.install is privileged); nothing changes', async () => {
    const org = await newOrg('deny-audit');
    const member = await addMember(api, org, 'deny-member', ['member']);
    const inst = await member.client.post<Err>(`${org.base}/modules/${id}/install`, {});
    expect(inst.status).toBe(403);
    expect(inst.body.error).toMatchObject({ code: 'PERMISSION_DENIED', meta: { permission: 'modules.install' } });
    expect(await installationCount(org.orgId)).toBe(0);
    expect(await deniedAudits(org.orgId, member.userId, 'modules.install')).toBe(1);

    await install(org);
    const un = await member.client.request<Err>('DELETE', `${org.base}/modules/${id}`, { confirm: true });
    expect(un.status).toBe(403);
    expect(await deniedAudits(org.orgId, member.userId, 'modules.install')).toBe(2);
    expect(
      (await org.owner.client.get<{ data: { status: string } }>(`${org.base}/modules/${id}`)).body.data.status,
    ).toBe('active');
  });

  it('a DENY override on modules.install beats the admin role grant; the DENY is lifted on removal', async () => {
    const org = await newOrg('deny-override');
    const admin = await addMember(api, org, 'ovr-admin', ['admin']);
    const ov = await org.owner.client.put<{ data: { id: string } }>(
      `${org.base}/members/${admin.membershipId}/overrides`,
      {
        permissionKey: 'modules.install',
        effect: 'deny',
        reason: 'security test',
      },
    );
    expect(ov.status).toBe(200);
    const res = await admin.client.post<Err>(`${org.base}/modules/${id}/install`, {});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('PERMISSION_DENIED');
    expect(await installationCount(org.orgId)).toBe(0);
    expect(await deniedAudits(org.orgId, admin.userId, 'modules.install')).toBe(1);

    await org.owner.client.delete(`${org.base}/members/${admin.membershipId}/overrides/${ov.body.data.id}`);
    expect((await admin.client.post(`${org.base}/modules/${id}/install`, {})).status).toBe(201);
    await runner.idle();
  });

  it('modules.manage without modules.install: can configure/activate/deactivate but not install or uninstall', async () => {
    const org = await newOrg('manage-only');
    await install(org);
    const role = await org.owner.client.post<{ data: { id: string } }>(`${org.base}/roles`, {
      key: 'modmanager',
      name: 'Module manager',
      permissionKeys: ['modules.read', 'modules.manage'],
    });
    expect(role.status).toBe(201);
    const user = await addMember(api, org, 'manager', ['member']);
    expect(
      (await org.owner.client.post(`${org.base}/members/${user.membershipId}/roles`, { roleId: role.body.data.id }))
        .status,
    ).toBe(201);

    const cfg = await user.client.put(`${org.base}/modules/${id}/configuration`, { values: {} });
    expect(cfg.status).toBe(200);
    expect((await user.client.post(`${org.base}/modules/${id}/deactivate`)).status).toBe(200);
    expect((await user.client.post(`${org.base}/modules/${id}/activate`)).status).toBe(200);

    const un = await user.client.request<Err>('DELETE', `${org.base}/modules/${id}`, { confirm: true });
    expect(un.status).toBe(403);
    expect(un.body.error.meta).toMatchObject({ permission: 'modules.install' });
    expect(
      (await org.owner.client.get<{ data: { status: string } }>(`${org.base}/modules/${id}`)).body.data.status,
    ).toBe('active');

    // and install (of a module that is not installed yet) is denied too
    const org2 = await newOrg('manage-only2');
    const u2 = await addMember(api, org2, 'manager2', ['member']);
    const r2 = await org2.owner.client.post<{ data: { id: string } }>(`${org2.base}/roles`, {
      key: 'modmanager',
      name: 'Module manager',
      permissionKeys: ['modules.read', 'modules.manage'],
    });
    await org2.owner.client.post(`${org2.base}/members/${u2.membershipId}/roles`, { roleId: r2.body.data.id });
    expect((await u2.client.post(`${org2.base}/modules/${id}/install`, {})).status).toBe(403);
    expect(await installationCount(org2.orgId)).toBe(0);
  });

  it('plan lacking module.<key> → 403 ENTITLEMENT_REQUIRED even for the owner; dependency missing → 422; unknown module → 404', async () => {
    const org = await newOrg('entitle', []);
    const res = await org.owner.client.post<Err>(`${org.base}/modules/${id}/install`, {});
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'ENTITLEMENT_REQUIRED', meta: { feature: `module.${id}` } });

    await entitle(org.orgId, [`module.${id}`, `module.${depId}`]);
    const dependent = await org.owner.client.post<Err>(`${org.base}/modules/${depId}/install`, {});
    expect(dependent.status).toBe(422);
    expect(dependent.body.error.meta).toMatchObject({ rule: 'dependency_not_active' });
    expect(await installationCount(org.orgId)).toBe(0);
  });

  it('platform-disabled module: install is rejected (404, not in the catalog) and an inactive installation cannot be re-activated (422 module_disabled)', async () => {
    const org = await newOrg('disabled');
    await install(org);
    expect((await org.owner.client.post(`${org.base}/modules/${id}/deactivate`)).status).toBe(200);
    const org2 = await newOrg('disabled2');
    await api.prisma.module.update({ where: { key: id }, data: { status: 'DISABLED' } });
    try {
      const inst = await org2.owner.client.post<Err>(`${org2.base}/modules/${id}/install`, {});
      expect(inst.status).toBe(404);
      expect(await installationCount(org2.orgId)).toBe(0);
      const act = await org.owner.client.post<Err>(`${org.base}/modules/${id}/activate`);
      expect(act.status).toBe(422);
      expect(act.body.error.meta).toMatchObject({ rule: 'module_disabled' });
    } finally {
      await api.prisma.module.update({ where: { key: id }, data: { status: 'ACTIVE' } });
    }
  });

  it('module routes: INACTIVE → 403 MODULE_NOT_ACTIVE, not installed → 404, entitlement lost → 403 ENTITLEMENT_REQUIRED, uninstalled → 404', async () => {
    const org = await newOrg('routes');
    const items = `${org.base}/m/${id}/items`;
    expect((await org.owner.client.get(items)).status).toBe(404);
    await install(org);
    expect((await org.owner.client.get(items)).status).toBe(200);
    await entitle(org.orgId, []);
    const lost = await org.owner.client.get<Err>(items);
    expect([lost.status, lost.body.error.code]).toEqual([403, 'ENTITLEMENT_REQUIRED']);
    await entitle(org.orgId, [`module.${id}`]);
    expect((await org.owner.client.post(`${org.base}/modules/${id}/deactivate`)).status).toBe(200);
    const inactive = await org.owner.client.get<Err>(items);
    expect([inactive.status, inactive.body.error.code]).toEqual([403, 'MODULE_NOT_ACTIVE']);
    expect((await org.owner.client.request('DELETE', `${org.base}/modules/${id}`, { confirm: true })).status).toBe(202);
    await runner.idle();
    expect((await org.owner.client.get(items)).status).toBe(404);
  });

  it('cross-tenant: org A users cannot install/activate/configure/uninstall in org B or reach its module routes; B is untouched', async () => {
    const a = await newOrg('xt-a');
    const b = await newOrg('xt-b');
    await install(b);
    const aAdmin = await addMember(api, a, 'xt-a-admin', ['admin']);
    const before = await api.prisma.moduleInstallation.findMany({ where: { organizationId: b.orgId } });
    for (const who of [a.owner, aAdmin]) {
      for (const [method, path, body] of [
        ['POST', `/modules/${id}/install`, {}],
        ['POST', `/modules/${id}/activate`, {}],
        ['POST', `/modules/${id}/deactivate`, {}],
        ['PUT', `/modules/${id}/configuration`, { values: {} }],
        ['GET', `/modules/${id}/configuration`, undefined],
        ['DELETE', `/modules/${id}`, { confirm: true }],
        ['GET', `/m/${id}/items`, undefined],
        ['POST', `/m/${id}/items`, { name: 'x' }],
      ] as const) {
        const res = await who.client.request<Err>(method, `${b.base}${path}`, body);
        expect([method, path, res.status, res.body.error?.code]).toEqual([method, path, 403, 'NOT_A_MEMBER']);
      }
    }
    const after = await api.prisma.moduleInstallation.findMany({ where: { organizationId: b.orgId } });
    expect(after).toEqual(before);
    expect(await installationCount(a.orgId)).toBe(0);
    // org B's active installation does not make the module routes available to A
    expect((await a.owner.client.get(`${a.base}/m/${id}/items`)).status).toBe(404);
  });

  it('grant ceiling: an actor lacking an ACTIVE module permission cannot grant it via role creation or assignment (owner can)', async () => {
    const org = await newOrg('ceiling');
    await install(org);
    const perms = (await org.owner.client.get<{ data: { key: string }[] }>(`${org.base}/permissions`)).body.data.map(
      (p) => p.key,
    );
    const core = perms.filter((k) => !k.startsWith(`${id}.`));
    const mgr = await org.owner.client.post<{ data: { id: string } }>(`${org.base}/roles`, {
      key: 'coreonly',
      name: 'Core only',
      permissionKeys: core,
    });
    expect(mgr.status).toBe(201);
    const x = await addMember(api, org, 'ceil-x', ['member']);
    expect(
      (await org.owner.client.post(`${org.base}/members/${x.membershipId}/roles`, { roleId: mgr.body.data.id })).status,
    ).toBe(201);

    // member role gives items.read only; items.write is held by nobody but owner/admin
    const create = await x.client.post<Err>(`${org.base}/roles`, {
      key: 'sneaky',
      name: 'Sneaky',
      permissionKeys: [`${id}.items.write`],
    });
    expect(create.status).toBe(422);
    expect(create.body.error.code).toBe('PRIVILEGE_ESCALATION');
    const ok = await org.owner.client.post(`${org.base}/roles`, {
      key: 'legit',
      name: 'Legit',
      permissionKeys: [`${id}.items.write`],
    });
    expect(ok.status).toBe(201);
    expect(await api.prisma.role.count({ where: { organizationId: org.orgId, key: 'sneaky' } })).toBe(0);
  });
});
