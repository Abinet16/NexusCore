/** P8-2 — module registry sync + catalog/admin APIs against real Postgres/Redis through the real AppModule. */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS, type ModuleManifest } from '@nexuscore/contracts';

import { ModulesRegistryService } from '../modules/modules-registry/application/modules-registry.service.js';
import { fixtureManifest } from './support/module-fixtures.js';
import { authzVersion, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import { createVerifiedUser, startCoreApi, type TestCoreApi } from './support/test-app.js';
import { unlimitedSnapshot } from './support/billing-stub.js';

type Catalog = {
  data: {
    key: string;
    version: string;
    entitlementStatus: string;
    installable: boolean;
    blockedReasons: { code: string; feature?: string; module?: string }[];
  }[];
};

describe('modules registry (P8-2)', () => {
  const suffix = randomUUID().slice(0, 8);
  const idA = `reg-a-${suffix}`;
  const idB = `reg-b-${suffix}`;
  const manifests: ModuleManifest[] = [
    fixtureManifest(idA),
    fixtureManifest(idB, { dependencies: [{ id: idA, version: '^1.0.0' }] }),
  ];
  let api: TestCoreApi;
  let org: TestOrg;
  let registry: ModulesRegistryService;
  const orgIds: string[] = [];

  const cleanupFixtures = async () => {
    const mods = await api.prisma.module.findMany({ where: { key: { in: [idA, idB] } }, select: { id: true } });
    const ids = mods.map((m) => m.id);
    await api.prisma.rolePermission.deleteMany({ where: { permission: { moduleId: { in: ids } } } });
    await api.prisma.permission.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.moduleDependency.deleteMany({ where: { moduleVersion: { moduleId: { in: ids } } } });
    await api.prisma.moduleVersion.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.module.deleteMany({ where: { id: { in: ids } } });
  };

  beforeAll(async () => {
    api = await startCoreApi({}, { manifests }); // boot sync registers the fixtures
    registry = api.app.get(ModulesRegistryService);
    org = await createOrg(api, 'reg');
    orgIds.push(org.orgId);
  });
  afterAll(async () => {
    await cleanupFixtures();
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  it('boot sync registered modules, versions, dependency, permissions and system-role grants', async () => {
    const mods = await api.prisma.module.findMany({ where: { key: { in: [idA, idB] } }, include: { versions: true } });
    expect(mods.map((m) => m.key).sort()).toEqual([idA, idB].sort());
    expect(mods.every((m) => m.status === 'ACTIVE' && m.versions.length === 1 && m.versions[0]!.isPublished)).toBe(
      true,
    );
    const perms = await api.prisma.permission.findMany({ where: { module: { key: idA } }, orderBy: { key: 'asc' } });
    expect(perms.map((p) => p.key)).toEqual([`${idA}.items.read`, `${idA}.items.write`]);
    const memberGrants = await api.prisma.rolePermission.findMany({
      where: { role: { key: 'member', organizationId: null }, permission: { module: { key: idA } } },
      select: { permission: { select: { key: true } } },
    });
    expect(memberGrants.map((g) => g.permission.key)).toEqual([`${idA}.items.read`]);
    expect(await api.prisma.moduleDependency.count({ where: { moduleVersion: { module: { key: idB } } } })).toBe(1);
  });

  it('sync is idempotent: no new rows, no authz bump, no audit row', async () => {
    const before = await authzVersion(api, org.orgId);
    const counts = async () => [
      await api.prisma.moduleVersion.count({ where: { module: { key: { in: [idA, idB] } } } }),
      await api.prisma.permission.count({ where: { module: { key: { in: [idA, idB] } } } }),
      await api.prisma.auditLog.count({ where: { action: 'modules.registry_synced' } }),
    ];
    const c1 = await counts();
    const r1 = await registry.sync();
    const r2 = await registry.sync();
    expect([r1, r2].map((r) => [r.registered.length, r.permissionsChanged, r.authzBumpedOrganizations])).toEqual([
      [0, false, 0],
      [0, false, 0],
    ]);
    expect(await counts()).toEqual(c1);
    expect((await authzVersion(api, org.orgId)).db).toBe(before.db);
  });

  it('a changed permission set bumps authz_version exactly once (db + redis) and deprecates removed permissions', async () => {
    const before = await authzVersion(api, org.orgId);
    manifests[0] = fixtureManifest(idA, {
      version: '1.1.0',
      permissions: [
        { key: `${idA}.items.read`, description: 'Read items', group: 'Items' },
        { key: `${idA}.items.admin`, description: 'Administer items', group: 'Items' },
      ],
      defaultRoleGrants: { admin: [`${idA}.items.read`, `${idA}.items.admin`], member: [`${idA}.items.read`] },
    });
    const first = await registry.sync();
    expect(first).toMatchObject({ registered: [`${idA}@1.1.0`], permissionsChanged: true });
    const after = await authzVersion(api, org.orgId);
    expect(after.db).toBe(before.db + 1);
    expect(after.redis).toBe(String(after.db));
    await registry.sync();
    expect((await authzVersion(api, org.orgId)).db).toBe(after.db);

    const perms = await api.prisma.permission.findMany({ where: { module: { key: idA } } });
    expect(Object.fromEntries(perms.map((p) => [p.key, p.isDeprecated]))).toEqual({
      [`${idA}.items.read`]: false,
      [`${idA}.items.write`]: true,
      [`${idA}.items.admin`]: false,
    });
    expect(
      await api.prisma.auditLog.count({
        where: {
          action: 'modules.registry_synced',
          metadata: { path: ['registered'], array_contains: [`${idA}@1.1.0`] },
        },
      }),
    ).toBe(1);
  });

  it('rejects a downgrade at sync (non-production boot/sync error) and keeps the registry unchanged', async () => {
    const saved = manifests[0]!;
    manifests[0] = fixtureManifest(idA, { version: '1.0.5' });
    await expect(registry.sync()).rejects.toThrow(/VERSION_DOWNGRADE/);
    manifests[0] = saved;
    expect((await registry.sync()).registered).toEqual([]);
  });

  it('removed manifests are marked DISABLED, never deleted', async () => {
    const saved = manifests.splice(1, 1);
    const result = await registry.sync();
    expect(result.disabled).toEqual([idB]);
    expect((await api.prisma.module.findUniqueOrThrow({ where: { key: idB } })).status).toBe('DISABLED');
    expect(await api.prisma.permission.count({ where: { module: { key: idB } } })).toBe(2);
    manifests.push(...saved);
  });

  it('catalog lists modules with entitlement status and blockers for the org', async () => {
    const snapshot = unlimitedSnapshot(org.orgId, 1);
    api.billing.set(snapshot);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '1');
    const missing = await org.owner.client.get<Catalog>(`${org.base}/modules/catalog`);
    expect(missing.status).toBe(200);
    const a = missing.body.data.find((m) => m.key === idA)!;
    expect(a).toMatchObject({ version: '1.1.0', entitlementStatus: 'missing', installable: false });
    expect(a.blockedReasons).toEqual([{ code: 'FEATURE_MISSING', feature: `module.${idA}` }]);
    // B was DISABLED by the removal test and is not listed
    expect(missing.body.data.some((m) => m.key === idB)).toBe(false);

    const entitled = unlimitedSnapshot(org.orgId, 2);
    entitled.features[`module.${idA}`] = { type: 'boolean', enabled: true, limit: null };
    api.billing.set(entitled);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '2');
    const ok = await org.owner.client.get<Catalog>(`${org.base}/modules/catalog`);
    expect(ok.body.data.find((m) => m.key === idA)).toMatchObject({
      entitlementStatus: 'entitled',
      installable: true,
      blockedReasons: [],
    });
  });

  it('a sync-disabled module is re-enabled when its manifest is bundled again; an admin-disabled one is never touched', async () => {
    // idB was DISABLED by the removal test (reason registry_sync) and its manifest is bundled again
    expect(await api.prisma.module.findUniqueOrThrow({ where: { key: idB } })).toMatchObject({
      status: 'DISABLED',
      disabledReason: 'registry_sync',
    });
    const back = await registry.sync();
    expect(back.reenabled).toEqual([idB]);
    expect(await api.prisma.module.findUniqueOrThrow({ where: { key: idB } })).toMatchObject({
      status: 'ACTIVE',
      disabledReason: null,
    });
    expect((await registry.sync()).reenabled).toEqual([]); // idempotent

    // a platform admin's DISABLED survives syncs (reason NULL)
    const admin = await createVerifiedUser(api, 'reg-admin2', { platformRole: 'PLATFORM_ADMIN' });
    const off = await admin.client.patch(`/api/v1/admin/modules/${idB}`, { status: 'disabled' });
    expect(off.status).toBe(200);
    expect((await registry.sync()).reenabled).toEqual([]);
    expect(await api.prisma.module.findUniqueOrThrow({ where: { key: idB } })).toMatchObject({
      status: 'DISABLED',
      disabledReason: null,
    });

    // an admin decision over a sync-disabled module takes ownership: later syncs leave it alone
    await admin.client.patch(`/api/v1/admin/modules/${idB}`, { status: 'active' });
    const saved = manifests.splice(1, 1);
    await registry.sync(); // disabled by sync again
    expect((await api.prisma.module.findUniqueOrThrow({ where: { key: idB } })).disabledReason).toBe('registry_sync');
    await admin.client.patch(`/api/v1/admin/modules/${idB}`, { status: 'disabled' }); // admin takes over
    manifests.push(...saved);
    expect((await registry.sync()).reenabled).toEqual([]);
    expect((await api.prisma.module.findUniqueOrThrow({ where: { key: idB } })).status).toBe('DISABLED');
    await admin.client.patch(`/api/v1/admin/modules/${idB}`, { status: 'active' });
  });

  it('admin endpoints: support reads, admin syncs, regular users get 403', async () => {
    const user = await createVerifiedUser(api, 'reg-user');
    const support = await createVerifiedUser(api, 'reg-support', { platformRole: 'PLATFORM_SUPPORT' });
    const admin = await createVerifiedUser(api, 'reg-admin', { platformRole: 'PLATFORM_ADMIN' });

    expect((await user.client.get('/api/v1/admin/modules')).status).toBe(403);
    expect((await user.client.post('/api/v1/admin/modules/sync', {})).status).toBe(403);
    const list = await support.client.get<{ data: { key: string; latestVersion: string }[] }>('/api/v1/admin/modules');
    expect(list.status).toBe(200);
    expect(list.body.data.find((m) => m.key === idA)?.latestVersion).toBe('1.1.0');
    const detail = await support.client.get<{ data: { permissions: unknown[]; versions: unknown[] } }>(
      `/api/v1/admin/modules/${idA}`,
    );
    expect(detail.body.data.versions).toHaveLength(2);
    expect(detail.body.data.permissions).toHaveLength(3);
    expect((await support.client.post('/api/v1/admin/modules/sync', {})).status).toBe(403);
    const sync = await admin.client.post<{ data: { registered: string[] } }>('/api/v1/admin/modules/sync', {});
    expect(sync.status).toBe(200);
    expect((await support.client.get('/api/v1/admin/modules/nope-nope')).status).toBe(404);
  });
});
