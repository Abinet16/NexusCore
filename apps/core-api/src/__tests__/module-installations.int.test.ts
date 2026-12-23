/** P8-3 — module installation lifecycle, configuration, entitlement loss and the anti-escalation regression. */
import { randomUUID } from 'node:crypto';

import { EVENT_TYPES, type IntegrationEvent, type ModuleManifest, REDIS_KEYS } from '@nexuscore/contracts';
import { defineServerModule, type ServerModuleDefinition } from '@nexuscore/plugin-sdk/server';
import { consumeOnce } from '@nexuscore/service-kit';

import { moduleEntitlementLossHandler } from '../domain/module-entitlement-loss.handler.js';
import { ModuleLifecycleRunner } from '../modules/module-installations/application/module-lifecycle.runner.js';
import { unlimitedSnapshot } from './support/billing-stub.js';
import { fixtureManifest } from './support/module-fixtures.js';
import { addMember, authzVersion, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import { startCoreApi, type TestCoreApi } from './support/test-app.js';

type Err = { error: { code: string; meta?: Record<string, unknown>; details?: { field: string }[] } };
type View = { data: { moduleKey: string; status: string; failureReason: string | null } };

describe('module installations (P8-3)', () => {
  const suffix = randomUUID().slice(0, 8);
  const idA = `inst-a-${suffix}`;
  const idB = `inst-b-${suffix}`;
  const calls: string[] = [];
  let failInstall = false;
  const hooksFor = (id: string) => ({
    onInstall: async () => {
      calls.push(`${id}:onInstall`);
      if (failInstall) throw new Error('seed failed');
    },
    onActivate: async () => void calls.push(`${id}:onActivate`),
    onDeactivate: async () => void calls.push(`${id}:onDeactivate`),
    onUninstall: async () => void calls.push(`${id}:onUninstall`),
  });
  const lifecycle = { onInstall: true, onActivate: true, onDeactivate: true, onUninstall: true };
  const manifests: ModuleManifest[] = [
    fixtureManifest(idA, {
      lifecycle,
      configurationSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          region: { type: 'string', enum: ['eu', 'us'], default: 'eu' },
          retries: { type: 'integer', minimum: 0, maximum: 5 },
        },
      },
    }),
    fixtureManifest(idB, { lifecycle, dependencies: [{ id: idA, version: '^1.0.0' }] }),
  ];
  const serverModules: ServerModuleDefinition[] = manifests.map((manifest) =>
    defineServerModule({ manifest, nestModule: class {}, hooks: hooksFor(manifest.id) }),
  );
  let api: TestCoreApi;
  let runner: ModuleLifecycleRunner;
  const orgIds: string[] = [];
  let ver = 1000;

  const newOrg = async (label: string, features: string[] = []): Promise<TestOrg> => {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    await entitle(org.orgId, features);
    return org;
  };
  const entitle = async (orgId: string, features: string[]) => {
    const v = ++ver;
    const snap = unlimitedSnapshot(orgId, v);
    for (const f of features) snap.features[f] = { type: 'boolean', enabled: true, limit: null };
    api.billing.set(snap);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(orgId), String(v));
  };
  const installAndSettle = async (org: TestOrg, key: string) => {
    const res = await org.owner.client.post<View>(`${org.base}/modules/${key}/install`, {});
    expect(res.status).toBe(201);
    await runner.idle();
    return res;
  };
  const status = async (org: TestOrg, key: string) =>
    (await org.owner.client.get<View>(`${org.base}/modules/${key}`)).body.data.status;
  const permKeys = async (org: TestOrg) =>
    (await org.owner.client.get<{ data: { key: string }[] }>(`${org.base}/permissions`)).body.data.map((p) => p.key);

  beforeAll(async () => {
    api = await startCoreApi({}, { manifests, serverModules });
    runner = api.app.get(ModuleLifecycleRunner);
  });
  beforeEach(() => {
    calls.length = 0;
    failInstall = false;
  });
  afterAll(async () => {
    const mods = await api.prisma.module.findMany({ where: { key: { in: [idA, idB] } }, select: { id: true } });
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

  it('regression: inviting the member role succeeds while a module granting it is NOT installed (no PRIVILEGE_ESCALATION)', async () => {
    const org = await newOrg('esc');
    expect(await permKeys(org)).not.toContain(`${idA}.items.read`);
    const member = await addMember(api, org, 'esc-member', ['member']); // throws on 422
    expect(member.membershipId).toBeTruthy();
  });

  it('latent escalation: an actor without the (inactive) module permission cannot grant it via a system role; owner can', async () => {
    const org = await newOrg('lat');
    const perms = await permKeys(org);
    const core = perms.filter((k) => k.split('.').length === 2);
    const role = await org.owner.client.post<{ data: { id: string } }>(`${org.base}/roles`, {
      key: 'coreadmin',
      name: 'Core admin',
      permissionKeys: core,
    });
    expect(role.status).toBe(201);
    const x = await addMember(api, org, 'lat-x', ['member']);
    // drop the member role so the actor has no raw grant of the module permission, keep the core-only custom role
    expect(
      (await org.owner.client.post(`${org.base}/members/${x.membershipId}/roles`, { roleId: role.body.data.id }))
        .status,
    ).toBe(201);
    const memberRole = await api.prisma.membershipRole.findFirstOrThrow({
      where: { membershipId: x.membershipId, role: { key: 'member' } },
    });
    expect(
      (await org.owner.client.delete(`${org.base}/members/${x.membershipId}/roles/${memberRole.id}`)).status,
    ).toBeLessThan(300);

    const adminRole = (await api.prisma.role.findFirstOrThrow({ where: { key: 'admin', organizationId: null } })).id;
    const memberRoleId = (await api.prisma.role.findFirstOrThrow({ where: { key: 'member', organizationId: null } }))
      .id;
    const denied = await x.client.post<Err>(`${org.base}/invitations`, {
      email: `lat-${suffix}@example.test`,
      roleIds: [adminRole],
    });
    expect(denied.status).toBe(422);
    expect(denied.body.error.code).toBe('PRIVILEGE_ESCALATION');
    const denied2 = await x.client.post<Err>(`${org.base}/invitations`, {
      email: `lat2-${suffix}@example.test`,
      roleIds: [memberRoleId],
    });
    expect(denied2.status).toBe(422);
    const ok = await org.owner.client.post(`${org.base}/invitations`, {
      email: `lat3-${suffix}@example.test`,
      roleIds: [adminRole],
    });
    expect(ok.status).toBe(201);
  });

  it('happy path: install → activate(auto) → configure → deactivate → uninstall; each hook once, audited, permissions only while active', async () => {
    const org = await newOrg('happy', [`module.${idA}`]);
    const v0 = (await authzVersion(api, org.orgId)).db;

    const res = await installAndSettle(org, idA);
    expect(res.body.data.status).toBe('installing'); // 201 returns the transitional state
    expect(await status(org, idA)).toBe('active');
    expect(calls).toEqual([`${idA}:onInstall`, `${idA}:onActivate`]);
    expect(await permKeys(org)).toEqual(expect.arrayContaining([`${idA}.items.read`, `${idA}.items.write`]));
    expect((await authzVersion(api, org.orgId)).db).toBeGreaterThan(v0);

    // configure: defaults applied, invalid rejected structurally
    const cfg = await org.owner.client.put<{ data: { values: Record<string, unknown> } }>(
      `${org.base}/modules/${idA}/configuration`,
      { values: { retries: 2 } },
    );
    expect(cfg.status).toBe(200);
    expect(cfg.body.data.values).toEqual({ region: 'eu', retries: 2 });
    const bad = await org.owner.client.put<Err>(`${org.base}/modules/${idA}/configuration`, {
      values: { region: 'asia', retries: 9, x: 1 },
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    expect(bad.body.error.details!.map((d) => d.field).sort()).toEqual(['values.region', 'values.retries', 'values.x']);
    const got = await org.owner.client.get<{ data: { values: unknown; schema: { type: string } } }>(
      `${org.base}/modules/${idA}/configuration`,
    );
    expect(got.body.data).toMatchObject({ values: { region: 'eu', retries: 2 }, schema: { type: 'object' } });

    const list = await org.owner.client.get<{ data: { moduleKey: string; status: string }[] }>(`${org.base}/modules`);
    expect(list.body.data).toMatchObject([{ moduleKey: idA, status: 'active' }]);

    const before = (await authzVersion(api, org.orgId)).db;
    const deact = await org.owner.client.post<View>(`${org.base}/modules/${idA}/deactivate`);
    expect(deact.status).toBe(200);
    expect(deact.body.data.status).toBe('inactive');
    expect((await authzVersion(api, org.orgId)).db).toBe(before + 1);
    expect(await permKeys(org)).not.toContain(`${idA}.items.read`);

    const un = await org.owner.client.request<View>('DELETE', `${org.base}/modules/${idA}`, {});
    expect(un.status).toBe(400); // confirm required
    const del = await org.owner.client.request<View>('DELETE', `${org.base}/modules/${idA}`, { confirm: true });
    expect(del.status).toBe(202);
    expect(del.body.data.status).toBe('uninstalling');
    await runner.idle();
    expect((await org.owner.client.get(`${org.base}/modules/${idA}`)).status).toBe(404);
    expect(calls).toEqual([`${idA}:onInstall`, `${idA}:onActivate`, `${idA}:onDeactivate`, `${idA}:onUninstall`]);

    const actions = (
      await api.prisma.auditLog.findMany({
        where: { organizationId: org.orgId, action: { startsWith: 'modules.' } },
        orderBy: { createdAt: 'asc' },
      })
    ).map((a) => a.action);
    expect(actions).toEqual([
      'modules.install_requested',
      'modules.installed',
      'modules.configured',
      'modules.deactivated',
      'modules.uninstall_requested',
      'modules.uninstalled',
    ]);
    expect(
      await api.prisma.outboxEvent.count({
        where: {
          organizationId: org.orgId,
          type: {
            in: [
              EVENT_TYPES.MODULE_INSTALLING,
              EVENT_TYPES.MODULE_INSTALLED,
              EVENT_TYPES.MODULE_DEACTIVATED,
              EVENT_TYPES.MODULE_UNINSTALLED,
            ],
          },
        },
      }),
    ).toBe(4);
  });

  it('reactivation: inactive → active re-checks entitlement and runs onActivate; module can be reinstalled (same row)', async () => {
    const org = await newOrg('react', [`module.${idA}`]);
    await installAndSettle(org, idA);
    await org.owner.client.post(`${org.base}/modules/${idA}/deactivate`);
    await entitle(org.orgId, []);
    const denied = await org.owner.client.post<Err>(`${org.base}/modules/${idA}/activate`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('ENTITLEMENT_REQUIRED');
    await entitle(org.orgId, [`module.${idA}`]);
    const ok = await org.owner.client.post<View>(`${org.base}/modules/${idA}/activate`);
    expect(ok.body.data.status).toBe('active');
    expect(await permKeys(org)).toContain(`${idA}.items.read`);
    const again = await org.owner.client.post<Err>(`${org.base}/modules/${idA}/activate`);
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_STATE_TRANSITION');
    await org.owner.client.request('DELETE', `${org.base}/modules/${idA}`, { confirm: true });
    await runner.idle();
    const rows = await api.prisma.moduleInstallation.findMany({ where: { organizationId: org.orgId } });
    await installAndSettle(org, idA);
    expect(await api.prisma.moduleInstallation.findMany({ where: { organizationId: org.orgId } })).toMatchObject([
      { id: rows[0]!.id, status: 'ACTIVE' },
    ]);
  });

  it('not entitled → 403 ENTITLEMENT_REQUIRED; nothing is created', async () => {
    const org = await newOrg('noent');
    const res = await org.owner.client.post<Err>(`${org.base}/modules/${idA}/install`, {});
    expect(res.status).toBe(403);
    expect(res.body.error).toMatchObject({ code: 'ENTITLEMENT_REQUIRED', meta: { feature: `module.${idA}` } });
    expect(await api.prisma.moduleInstallation.count({ where: { organizationId: org.orgId } })).toBe(0);
    expect((await org.owner.client.post<Err>(`${org.base}/modules/unknown-${suffix}/install`, {})).status).toBe(404);
  });

  it('billing down without a current snapshot → 503 DEPENDENCY_UNAVAILABLE on install (fail closed)', async () => {
    const org = await createOrg(api, 'down');
    orgIds.push(org.orgId);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), String(++ver)); // no snapshot cached at this version
    api.billing.down = true;
    try {
      const res = await org.owner.client.post<Err>(`${org.base}/modules/${idA}/install`, {});
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
    } finally {
      api.billing.down = false;
    }
  });

  it('missing dependency → 422; dependents block deactivate/uninstall with 409', async () => {
    const org = await newOrg('deps', [`module.${idA}`, `module.${idB}`]);
    const missing = await org.owner.client.post<Err>(`${org.base}/modules/${idB}/install`, {});
    expect(missing.status).toBe(422);
    expect(missing.body.error).toMatchObject({
      code: 'BUSINESS_RULE_VIOLATION',
      meta: { rule: 'dependency_not_active' },
    });

    await installAndSettle(org, idA);
    await installAndSettle(org, idB);
    expect(await status(org, idB)).toBe('active');
    const deact = await org.owner.client.post<Err>(`${org.base}/modules/${idA}/deactivate`);
    expect(deact.status).toBe(409);
    expect(deact.body.error).toMatchObject({ code: 'CONFLICT', meta: { rule: 'active_dependents' } });
    const un = await org.owner.client.request<Err>('DELETE', `${org.base}/modules/${idA}`, { confirm: true });
    expect(un.status).toBe(409);
    expect(await status(org, idA)).toBe('active');

    // dependents first, then the dependency
    expect((await org.owner.client.post(`${org.base}/modules/${idB}/deactivate`)).status).toBe(200);
    expect((await org.owner.client.post(`${org.base}/modules/${idA}/deactivate`)).status).toBe(200);
    const dup = await org.owner.client.post<Err>(`${org.base}/modules/${idA}/install`, {});
    expect(dup.status).toBe(409);
  });

  it('a failing onInstall hook leaves the installation FAILED (no partial activation); retry succeeds; abandon works', async () => {
    const org = await newOrg('fail', [`module.${idA}`]);
    failInstall = true;
    await installAndSettle(org, idA);
    const failed = await org.owner.client.get<View>(`${org.base}/modules/${idA}`);
    expect(failed.body.data).toMatchObject({
      status: 'failed',
      failureReason: expect.stringContaining('onInstall failed'),
    });
    expect(calls).toEqual([`${idA}:onInstall`]);
    expect(await permKeys(org)).not.toContain(`${idA}.items.read`);
    expect(
      await api.prisma.auditLog.count({
        where: { organizationId: org.orgId, action: 'modules.install_failed', outcome: 'FAILURE' },
      }),
    ).toBe(1);

    failInstall = false;
    await installAndSettle(org, idA); // FAILED → INSTALLING → ACTIVE
    expect(await status(org, idA)).toBe('active');

    const org2 = await newOrg('abandon', [`module.${idA}`]);
    failInstall = true;
    await installAndSettle(org2, idA);
    const abandon = await org2.owner.client.request<View>('DELETE', `${org2.base}/modules/${idA}`, { confirm: true });
    expect(abandon.status).toBe(202);
    expect(abandon.body.data.status).toBe('uninstalled');
  });

  it('member without modules.install / modules.manage → 403; reads allowed', async () => {
    const org = await newOrg('rbac', [`module.${idA}`]);
    await installAndSettle(org, idA);
    const member = await addMember(api, org, 'rbac-member', ['member']);
    for (const [method, path, body] of [
      ['POST', `/modules/${idB}/install`, {}],
      ['POST', `/modules/${idA}/deactivate`, {}],
      ['POST', `/modules/${idA}/activate`, {}],
      ['PUT', `/modules/${idA}/configuration`, { values: {} }],
      ['DELETE', `/modules/${idA}`, { confirm: true }],
    ] as const) {
      const res = await member.client.request<Err>(method, `${org.base}${path}`, body);
      expect([method, path, res.status, res.body.error?.code]).toEqual([method, path, 403, 'PERMISSION_DENIED']);
    }
    expect((await member.client.get(`${org.base}/modules`)).status).toBe(200);
    expect((await member.client.get(`${org.base}/modules/${idA}`)).status).toBe(200);
    expect(await status(org, idA)).toBe('active');
  });

  it('permissions of a module are effective for members only while it is active', async () => {
    const org = await newOrg('eff', [`module.${idA}`]);
    const member = await addMember(api, org, 'eff-member', ['member']);
    const effective = async () => {
      const ctx = await member.client.get<{ data: { permissions: string[] } }>(`${org.base}/context`);
      return ctx.body.data.permissions;
    };
    expect(await effective()).not.toContain(`${idA}.items.read`);
    await installAndSettle(org, idA);
    expect(await effective()).toContain(`${idA}.items.read`);
    await org.owner.client.post(`${org.base}/modules/${idA}/deactivate`);
    expect(await effective()).not.toContain(`${idA}.items.read`);
  });

  it('entitlement loss (entitlements.changed) deactivates the module and its dependents, notifies admins, audits and bumps authz', async () => {
    const org = await newOrg('loss', [`module.${idA}`, `module.${idB}`]);
    await installAndSettle(org, idA);
    await installAndSettle(org, idB);
    const before = (await authzVersion(api, org.orgId)).db;

    const event: IntegrationEvent = {
      id: randomUUID(),
      type: EVENT_TYPES.ENTITLEMENTS_CHANGED,
      version: 1,
      source: 'billing-service',
      organizationId: org.orgId,
      occurredAt: new Date().toISOString(),
      traceparent: null,
      actor: { type: 'system' },
      payload: { organizationId: org.orgId, version: 5, lostFeatures: [`module.${idA}`], gainedFeatures: [] },
    };
    const run = () =>
      consumeOnce(
        api.prisma,
        event,
        moduleEntitlementLossHandler.consumer,
        (tx) => moduleEntitlementLossHandler.handle(event, tx),
        { timeout: 30_000 },
      );
    await run();
    await run(); // redelivery is a no-op

    const rows = await api.prisma.moduleInstallation.findMany({
      where: { organizationId: org.orgId },
      include: { module: true },
    });
    expect(Object.fromEntries(rows.map((r) => [r.module.key, [r.status, r.failureReason]]))).toEqual({
      [idA]: ['INACTIVE', 'entitlement_lost'],
      [idB]: ['INACTIVE', 'entitlement_lost'],
    });
    expect((await authzVersion(api, org.orgId)).db).toBe(before + 1);
    expect(
      await api.prisma.auditLog.count({
        where: { organizationId: org.orgId, action: 'modules.deactivated', actorType: 'SYSTEM' },
      }),
    ).toBe(2);
    const notes = await api.prisma.outboxEvent.findMany({
      where: { organizationId: org.orgId, type: EVENT_TYPES.NOTIFICATION_REQUESTED },
    });
    const lossNote = notes
      .map((n) => (n.payload as { payload: { type: string; recipients: { userIds: string[] } } }).payload)
      .filter((p) => p.type === 'module.entitlement_lost');
    expect(lossNote).toHaveLength(1);
    expect(lossNote[0]!.recipients.userIds).toContain(org.owner.userId);
    expect(await permKeys(org)).not.toContain(`${idA}.items.read`);

    // data retained: re-activation possible once the entitlement is back (dependency first)
    await entitle(org.orgId, [`module.${idA}`, `module.${idB}`]);
    expect((await org.owner.client.post(`${org.base}/modules/${idB}/activate`)).status).toBe(422); // dependency inactive
    expect((await org.owner.client.post(`${org.base}/modules/${idA}/activate`)).status).toBe(200);
    expect((await org.owner.client.post(`${org.base}/modules/${idB}/activate`)).status).toBe(200);
  });
});
