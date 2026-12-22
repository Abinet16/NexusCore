/** P7-2 — settings registry APIs (org / user / platform) against real Postgres/Redis through the real AppModule. */
import { addMember, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import { createVerifiedUser, enrollTotp, HttpClient, startCoreApi, type TestCoreApi } from './support/test-app.js';

type Settings = { data: Record<string, unknown> };
type Err = { error: { code: string; details?: { field?: string; code: string }[] } };

describe('settings (P7-2)', () => {
  let api: TestCoreApi;
  const orgIds: string[] = [];
  let platformBackup: { key: string; value: unknown }[] = [];

  beforeAll(async () => {
    api = await startCoreApi();
    platformBackup = (await api.prisma.platformSetting.findMany()) as never;
  });
  afterAll(async () => {
    await api.prisma.platformSetting.deleteMany({ where: { key: 'platform.signup_enabled' } });
    for (const r of platformBackup.filter((r) => r.key === 'platform.signup_enabled'))
      await api.prisma.platformSetting.create({ data: { key: r.key, value: r.value as never } });
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  async function newOrg(label: string): Promise<TestOrg> {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    return org;
  }

  it('org: defaults merged, owner updates, audit row, null resets', async () => {
    const org = await newOrg('set-org');
    const initial = await org.owner.client.get<Settings>(`${org.base}/settings`);
    expect(initial.status).toBe(200);
    expect(initial.body.data).toEqual({
      'general.locale': 'en',
      'general.timezone': 'UTC',
      'security.require_2fa': false,
    });

    await enrollTotp(org.owner.client); // requiring 2FA needs 2FA on the owner's own account (P11-4 lock-out guard)
    const patched = await org.owner.client.patch<Settings>(`${org.base}/settings`, {
      'general.timezone': 'Africa/Addis_Ababa',
      'security.require_2fa': true,
    });
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ 'general.timezone': 'Africa/Addis_Ababa', 'security.require_2fa': true });

    const audit = await api.prisma.auditLog.findFirstOrThrow({
      where: { organizationId: org.orgId, action: 'settings.organization_updated' },
    });
    expect(audit.actorUserId).toBe(org.owner.userId);
    expect(audit.metadata).toMatchObject({
      keys: ['general.timezone', 'security.require_2fa'],
      after: { 'general.timezone': 'Africa/Addis_Ababa' },
    });

    const reset = await org.owner.client.patch<Settings>(`${org.base}/settings`, { 'general.timezone': null });
    expect(reset.body.data['general.timezone']).toBe('UTC');
    expect(await api.prisma.organizationSetting.count({ where: { organizationId: org.orgId } })).toBe(1);
  });

  it('org: invalid value and unknown key → 400 with nothing persisted', async () => {
    const org = await newOrg('set-invalid');
    const bad = await org.owner.client.patch<Err>(`${org.base}/settings`, {
      'general.timezone': 'Mars/Base',
      'general.locale': 'am',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_FAILED');
    expect(bad.body.error.details?.[0]?.field).toBe('general.timezone');
    const unknown = await org.owner.client.patch<Err>(`${org.base}/settings`, { 'made.up': 1 });
    expect(unknown.status).toBe(400);
    expect(unknown.body.error.details?.[0]?.code).toBe('UNKNOWN_SETTING');
    expect(await api.prisma.organizationSetting.count({ where: { organizationId: org.orgId } })).toBe(0);
  });

  it('org: RBAC (member 403, billing_manager reads but cannot write) and cross-tenant NOT_A_MEMBER 403', async () => {
    const org = await newOrg('set-rbac');
    const other = await newOrg('set-other');
    const member = await addMember(api, org, 'set-member', ['member']);
    const billing = await addMember(api, org, 'set-billing', ['billing_manager']);

    expect((await member.client.get(`${org.base}/settings`)).status).toBe(403);
    expect((await billing.client.get(`${org.base}/settings`)).status).toBe(200);
    expect((await billing.client.patch(`${org.base}/settings`, { 'general.locale': 'am' })).status).toBe(403);
    expect((await member.client.patch(`${org.base}/settings`, { 'general.locale': 'am' })).status).toBe(403);

    // project convention (cross-tenant matrix): foreign org id → 403 NOT_A_MEMBER; unknown org → 404
    const foreign = await other.owner.client.get<Err>(`${org.base}/settings`);
    expect([foreign.status, foreign.body.error.code]).toEqual([403, 'NOT_A_MEMBER']);
    expect((await other.owner.client.patch(`${org.base}/settings`, { 'general.locale': 'am' })).status).toBe(403);
    expect((await other.owner.client.get('/api/v1/orgs/00000000-0000-7000-8000-000000000000/settings')).status).toBe(
      404,
    );
    expect(await api.prisma.organizationSetting.count({ where: { organizationId: org.orgId } })).toBe(0);
  });

  it('user: own settings only, validated, audited', async () => {
    const a = await createVerifiedUser(api, 'set-user-a');
    const b = await createVerifiedUser(api, 'set-user-b');
    const initial = await a.client.get<Settings>('/api/v1/me/settings');
    expect(initial.body.data).toEqual({ locale: 'en', 'ui.theme': 'system', 'ui.last_organization_id': null });

    const patched = await a.client.patch<Settings>('/api/v1/me/settings', { 'ui.theme': 'dark', locale: 'am' });
    expect(patched.status).toBe(200);
    expect(patched.body.data).toMatchObject({ 'ui.theme': 'dark', locale: 'am' });

    expect((await b.client.get<Settings>('/api/v1/me/settings')).body.data['ui.theme']).toBe('system');
    expect((await a.client.patch<Err>('/api/v1/me/settings', { 'ui.theme': 'neon' })).status).toBe(400);
    expect((await a.client.patch<Err>('/api/v1/me/settings', { 'general.timezone': 'UTC' })).status).toBe(400);
    // a body cannot target another user
    expect((await a.client.patch<Err>('/api/v1/me/settings', { userId: b.userId })).status).toBe(400);
    expect(await api.prisma.userSetting.count({ where: { userId: b.userId } })).toBe(0);

    const audit = await api.prisma.auditLog.findFirstOrThrow({
      where: { actorUserId: a.userId, action: 'settings.user_updated' },
    });
    expect(audit.organizationId).toBeNull();
    expect((await new HttpClient(api.base, api.config.APP_URL).get('/api/v1/me/settings')).status).toBe(401);
  });

  it('platform: admin reads/writes, support reads only, plain users 403, audited', async () => {
    const admin = await createVerifiedUser(api, 'set-admin', { platformRole: 'PLATFORM_ADMIN' });
    const support = await createVerifiedUser(api, 'set-support', { platformRole: 'PLATFORM_SUPPORT' });
    const user = await createVerifiedUser(api, 'set-plain');

    expect((await user.client.get('/api/v1/admin/settings')).status).toBe(403);
    expect((await support.client.get<Settings>('/api/v1/admin/settings')).status).toBe(200);
    expect((await support.client.patch('/api/v1/admin/settings', { 'platform.signup_enabled': false })).status).toBe(
      403,
    );

    const patched = await admin.client.patch<Settings>('/api/v1/admin/settings', { 'platform.signup_enabled': false });
    expect(patched.status).toBe(200);
    expect(patched.body.data['platform.signup_enabled']).toBe(false);
    expect((await support.client.get<Settings>('/api/v1/admin/settings')).body.data['platform.signup_enabled']).toBe(
      false,
    );
    expect((await admin.client.patch<Err>('/api/v1/admin/settings', { 'general.locale': 'en' })).status).toBe(400);

    const audit = await api.prisma.auditLog.findFirstOrThrow({
      where: { actorUserId: admin.userId, action: 'settings.platform_updated' },
    });
    expect(audit).toMatchObject({ organizationId: null, actorType: 'PLATFORM_ADMIN' });
  });
});
