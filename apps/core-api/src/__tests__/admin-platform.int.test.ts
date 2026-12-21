/**
 * P9-2a — platform admin API of core-api: organizations, users, modules, settings, audit activity.
 * Real AppModule + Postgres/Redis. Non-admins get 403 on every route; support reads only; every mutation is audited.
 */
import { randomUUID } from 'node:crypto';

import type { ModuleManifest } from '@nexuscore/contracts';

import { fixtureManifest } from './support/module-fixtures.js';
import { cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import { createVerifiedUser, startCoreApi, type TestCoreApi } from './support/test-app.js';

type Page<T> = {
  data: T[];
  meta: { pagination: { type: string; page: number; pageSize: number; totalItems: number; totalPages: number } };
};
type One<T> = { data: T; error?: { code: string } };
type Err = { error: { code: string } };

describe('platform admin API (P9-2a)', () => {
  const suffix = randomUUID().slice(0, 8);
  const moduleId = `adm-${suffix}`;
  const manifests: ModuleManifest[] = [fixtureManifest(moduleId)];
  let api: TestCoreApi;
  let org: TestOrg;
  let admin: Awaited<ReturnType<typeof createVerifiedUser>>;
  let support: typeof admin;
  let plain: typeof admin;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi({}, { manifests });
    org = await createOrg(api, `adm-${suffix}`);
    orgIds.push(org.orgId);
    admin = await createVerifiedUser(api, 'adm-admin', { platformRole: 'PLATFORM_ADMIN' });
    support = await createVerifiedUser(api, 'adm-support', { platformRole: 'PLATFORM_SUPPORT' });
    plain = await createVerifiedUser(api, 'adm-plain');
  });
  afterAll(async () => {
    const mods = await api.prisma.module.findMany({ where: { key: moduleId }, select: { id: true } });
    const ids = mods.map((m) => m.id);
    await api.prisma.rolePermission.deleteMany({ where: { permission: { moduleId: { in: ids } } } });
    await api.prisma.permission.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.moduleVersion.deleteMany({ where: { moduleId: { in: ids } } });
    await api.prisma.module.deleteMany({ where: { id: { in: ids } } });
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  const ROUTES: [string, string, unknown?][] = [
    ['GET', '/api/v1/admin/organizations'],
    ['GET', `/api/v1/admin/organizations/${randomUUID()}`],
    ['POST', `/api/v1/admin/organizations/${randomUUID()}/suspend`, { reason: 'x' }],
    ['POST', `/api/v1/admin/organizations/${randomUUID()}/reactivate`, {}],
    ['GET', '/api/v1/admin/users'],
    ['GET', `/api/v1/admin/users/${randomUUID()}`],
    ['POST', `/api/v1/admin/users/${randomUUID()}/disable`, {}],
    ['POST', `/api/v1/admin/users/${randomUUID()}/enable`, {}],
    ['GET', '/api/v1/admin/modules'],
    ['PATCH', `/api/v1/admin/modules/${randomUUID()}`, { status: 'disabled' }],
    ['GET', '/api/v1/admin/settings'],
    ['PATCH', '/api/v1/admin/settings', { 'platform.signup_enabled': true }],
    ['GET', '/api/v1/admin/audit-logs'],
  ];

  it('regular users get 403 PLATFORM_ROLE_REQUIRED on every admin route', async () => {
    for (const [method, path, body] of ROUTES) {
      const res = await plain.client.request<Err>(method, path, body);
      expect([method, path, res.status, res.body.error?.code]).toEqual([method, path, 403, 'PLATFORM_ROLE_REQUIRED']);
    }
  });

  it('support cannot call any mutation (403)', async () => {
    for (const [method, path, body] of ROUTES.filter(([m]) => m !== 'GET')) {
      expect([method, path, (await support.client.request(method, path, body)).status]).toEqual([method, path, 403]);
    }
  });

  it('organizations: list/search/detail with pagination envelope', async () => {
    const list = await support.client.get<Page<{ id: string; name: string; memberCount: number; status: string }>>(
      `/api/v1/admin/organizations?q=${encodeURIComponent(`adm-${suffix}`)}&pageSize=5`,
    );
    expect(list.status).toBe(200);
    expect(list.body.meta.pagination).toMatchObject({
      type: 'page',
      page: 1,
      pageSize: 5,
      totalItems: 1,
      totalPages: 1,
    });
    expect(list.body.data[0]).toMatchObject({ id: org.orgId, status: 'active', memberCount: 1 });

    const none = await admin.client.get<Page<unknown>>('/api/v1/admin/organizations?q=zzz-no-such-org-zzz');
    expect(none.body.data).toEqual([]);
    expect(
      (await admin.client.get<Page<unknown>>('/api/v1/admin/organizations?status=suspended&sort=name')).status,
    ).toBe(200);

    const detail = await support.client.get<One<{ id: string; modules: unknown[]; createdById: string }>>(
      `/api/v1/admin/organizations/${org.orgId}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.data).toMatchObject({ id: org.orgId, createdById: org.owner.userId, modules: [] });
    expect((await admin.client.get(`/api/v1/admin/organizations/${randomUUID()}`)).status).toBe(404);
    expect((await admin.client.get('/api/v1/admin/organizations/not-a-uuid')).status).toBe(404);
  });

  it('organizations: list validation rejects bad input', async () => {
    for (const q of ['page=0', 'pageSize=1000', 'status=bogus', 'sort=hax', 'unknown=1']) {
      expect([q, (await admin.client.get(`/api/v1/admin/organizations?${q}`)).status]).toEqual([q, 400]);
    }
  });

  it('organizations: suspend / reactivate are enforced, audited and emit status events', async () => {
    const path = `/api/v1/admin/organizations/${org.orgId}`;
    expect((await admin.client.post<Err>(`${path}/suspend`, {})).status).toBe(400); // reason required
    expect((await admin.client.post<Err>(`${path}/suspend`, { reason: 'abuse', extra: 1 })).status).toBe(400);

    const suspended = await admin.client.post<One<{ status: string; suspendedReason: string }>>(`${path}/suspend`, {
      reason: 'abuse',
    });
    expect(suspended.status).toBe(200);
    expect(suspended.body.data).toMatchObject({ status: 'suspended', suspendedReason: 'abuse' });
    expect((await admin.client.post<Err>(`${path}/suspend`, { reason: 'again' })).status).toBe(409);

    // tenant routes now refuse; platform detail still works
    const blocked = await org.owner.client.get<Err>(`${org.base}/members`);
    expect([blocked.status, blocked.body.error.code]).toEqual([403, 'ORGANIZATION_SUSPENDED']);
    expect((await admin.client.get(path)).status).toBe(200);

    const audit = await api.prisma.auditLog.findFirstOrThrow({
      where: { organizationId: org.orgId, action: 'platform.organization_suspended' },
    });
    expect(audit).toMatchObject({ actorType: 'PLATFORM_ADMIN', actorUserId: admin.userId, resourceId: org.orgId });
    const event = await api.prisma.outboxEvent.findFirstOrThrow({
      where: { organizationId: org.orgId, type: 'organization.status_changed' },
    });
    expect((event.payload as { payload: { from: string; to: string } }).payload).toMatchObject({
      from: 'active',
      to: 'suspended',
    });

    expect((await admin.client.post(`${path}/reactivate`, { reason: 'nope' })).status).toBe(400);
    const back = await admin.client.post<One<{ status: string; suspendedReason: string | null }>>(
      `${path}/reactivate`,
      {},
    );
    expect(back.body.data).toMatchObject({ status: 'active', suspendedReason: null });
    expect((await admin.client.post(`${path}/reactivate`, {})).status).toBe(409);
    expect((await org.owner.client.get(`${org.base}/members`)).status).toBe(200);
    expect(
      await api.prisma.auditLog.count({
        where: { organizationId: org.orgId, action: 'platform.organization_reactivated' },
      }),
    ).toBe(1);
    expect(
      (await admin.client.post(`/api/v1/admin/organizations/${randomUUID()}/suspend`, { reason: 'x' })).status,
    ).toBe(404);

    // activity: the platform audit query sees the change
    const activity = await support.client.get<{ data: { action: string }[] }>(
      `/api/v1/admin/audit-logs?organizationId=${org.orgId}&action=platform.organization_suspended`,
    );
    expect(activity.status).toBe(200);
    expect(activity.body.data.map((e) => e.action)).toContain('platform.organization_suspended');
  });

  it('users: list/search/filter/detail', async () => {
    const list = await support.client.get<
      Page<{ id: string; email: string; platformRole: string; disabledAt: string | null }>
    >(`/api/v1/admin/users?q=${encodeURIComponent(org.owner.email.slice(0, 18))}`);
    expect(list.status).toBe(200);
    expect(list.body.data.map((u) => u.id)).toContain(org.owner.userId);
    expect(list.body.meta.pagination.type).toBe('page');
    const admins = await admin.client.get<Page<{ platformRole: string }>>(
      '/api/v1/admin/users?platformRole=platform_admin&pageSize=100',
    );
    expect(admins.body.data.length).toBeGreaterThan(0);
    expect(admins.body.data.every((u) => u.platformRole === 'platform_admin')).toBe(true);
    for (const q of ['status=nope', 'platformRole=root', 'pageSize=0']) {
      expect((await admin.client.get(`/api/v1/admin/users?${q}`)).status).toBe(400);
    }

    const detail = await support.client.get<
      One<{ email: string; memberships: { organizationId: string; status: string }[] }>
    >(`/api/v1/admin/users/${org.owner.userId}`);
    expect(detail.body.data.memberships).toEqual([
      expect.objectContaining({ organizationId: org.orgId, status: 'active' }),
    ]);
    expect(JSON.stringify(detail.body)).not.toMatch(/password|token/i);
    expect((await admin.client.get(`/api/v1/admin/users/${randomUUID()}`)).status).toBe(404);
  });

  it('users: disable/enable stay admin-only, audited, and block self-disable', async () => {
    const victim = await createVerifiedUser(api, 'adm-victim');
    expect((await support.client.post(`/api/v1/admin/users/${victim.userId}/disable`, {})).status).toBe(403);
    expect((await admin.client.post(`/api/v1/admin/users/${victim.userId}/disable`, {})).status).toBe(200);
    const disabled = await admin.client.get<Page<{ id: string }>>(
      '/api/v1/admin/users?status=disabled&pageSize=100&sort=-createdAt',
    );
    expect(disabled.body.data.map((u) => u.id)).toContain(victim.userId);
    expect((await admin.client.post(`/api/v1/admin/users/${victim.userId}/enable`, {})).status).toBe(200);
    expect((await admin.client.post(`/api/v1/admin/users/${admin.userId}/disable`, {})).status).toBe(422);
    expect(
      await api.prisma.auditLog.count({
        where: { resourceId: victim.userId, action: { in: ['platform.user_disabled', 'platform.user_enabled'] } },
      }),
    ).toBe(2);
  });

  it('modules: list shows platform flag; PATCH disables platform-wide, audited, idempotent', async () => {
    const list = await support.client.get<{ data: { key: string; status: string; platformEnabled: boolean }[] }>(
      '/api/v1/admin/modules',
    );
    expect(list.body.data.find((m) => m.key === moduleId)).toMatchObject({ status: 'ACTIVE', platformEnabled: true });

    const path = `/api/v1/admin/modules/${moduleId}`;
    expect((await admin.client.patch(path, { status: 'bogus' })).status).toBe(400);
    expect((await admin.client.patch(path, {})).status).toBe(400);
    expect((await admin.client.patch('/api/v1/admin/modules/nope-nope', { status: 'disabled' })).status).toBe(404);

    const off = await admin.client.patch<One<{ status: string }>>(path, { status: 'disabled' });
    expect(off.status).toBe(200);
    expect(off.body.data.status).toBe('DISABLED');
    await admin.client.patch(path, { status: 'disabled' }); // idempotent: no second audit row
    const rows = await api.prisma.auditLog.findMany({
      where: { action: 'platform.module_status_changed', resourceId: moduleId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: 'PLATFORM_ADMIN', actorUserId: admin.userId, organizationId: null });
    expect(rows[0]!.metadata).toMatchObject({ from: 'active', to: 'disabled' });

    const catalog = await org.owner.client.get<{ data: { key: string }[] }>(`${org.base}/modules/catalog`);
    expect(catalog.body.data.map((m) => m.key)).not.toContain(moduleId);

    expect((await admin.client.patch(path, { status: 'active' })).status).toBe(200);
    const catalogAgain = await org.owner.client.get<{ data: { key: string }[] }>(`${org.base}/modules/catalog`);
    expect(catalogAgain.body.data.map((m) => m.key)).toContain(moduleId);
  });

  it('settings: support reads, admin updates with audit (existing P7 route, regression)', async () => {
    expect((await support.client.get('/api/v1/admin/settings')).status).toBe(200);
    const res = await admin.client.patch('/api/v1/admin/settings', { 'platform.signup_enabled': true });
    expect(res.status).toBe(200);
    expect(
      await api.prisma.auditLog.count({ where: { actorUserId: admin.userId, action: 'settings.platform_updated' } }),
    ).toBeGreaterThan(0);
  });
});
