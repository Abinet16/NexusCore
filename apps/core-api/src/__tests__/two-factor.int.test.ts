/**
 * P11-4 — TOTP two-factor authentication (Better Auth `twoFactor` plugin) end to end against the real
 * AppModule + Postgres/Redis: enrollment, sign-in challenge, backup codes, disable, audit, platform-role and
 * `security.require_2fa` enforcement, attempt limits, breached-password check (mocked range API).
 */
import { createHash } from 'node:crypto';

import { addMember, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import {
  createVerifiedUser,
  enrollTotp,
  HttpClient,
  PASSWORD,
  startCoreApi,
  type TestCoreApi,
} from './support/test-app.js';
import { secretFromUri, totp, wrongCode } from './support/totp.js';

type Err = { error: { code: string; meta?: Record<string, unknown> } };
type AuthErr = { code?: string; message?: string };

describe('two-factor authentication (integration)', () => {
  let api: TestCoreApi;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi();
  });
  afterAll(async () => {
    if (api) await cleanupOrgs(api, orgIds);
    await api?.close();
  });

  const audit = (userId: string) =>
    api.prisma.auditLog
      .findMany({
        where: { actorUserId: userId, action: { startsWith: 'user.two_factor' } },
        orderBy: { createdAt: 'asc' },
      })
      .then((rows) => rows.map((r) => r.action));

  const signInWithPassword = (email: string) => {
    const client = new HttpClient(api.base, api.config.APP_URL);
    return {
      client,
      request: client.post<{ twoFactorRedirect?: boolean; twoFactorMethods?: string[] }>('/api/auth/sign-in/email', {
        email,
        password: PASSWORD,
      }),
    };
  };

  it('enrolls: secret + backup codes are encrypted at rest; 2FA is off until the first code verifies', async () => {
    const user = await createVerifiedUser(api, 'tf-enroll');
    const bad = await user.client.post<AuthErr>('/api/auth/two-factor/enable', { password: 'not-my-password-123' });
    expect(bad.status).toBe(400);

    const enable = await user.client.post<{ totpURI: string; backupCodes: string[] }>('/api/auth/two-factor/enable', {
      password: PASSWORD,
    });
    expect(enable.status).toBe(200);
    expect(enable.body.totpURI).toMatch(/^otpauth:\/\/totp\/NexusCore:/);
    expect(enable.body.backupCodes).toHaveLength(10);
    const secret = secretFromUri(enable.body.totpURI);

    const row = await api.prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.userId } });
    expect(row.verified).toBe(false);
    expect(row.secret).not.toContain(secret);
    for (const code of enable.body.backupCodes) expect(row.backupCodes).not.toContain(code);
    expect((await api.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).twoFactorEnabled).toBe(false);
    const me0 = await user.client.get<{ data: { twoFactorEnabled: boolean } }>('/api/v1/me');
    expect(me0.body.data.twoFactorEnabled).toBe(false);
    // a pending enrollment does not change sign-in
    expect((await signInWithPassword(user.email).request).body.twoFactorRedirect).toBeUndefined();

    const wrong = await user.client.post<AuthErr>('/api/auth/two-factor/verify-totp', { code: wrongCode(secret) });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe('INVALID_CODE');
    expect((await api.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).twoFactorEnabled).toBe(false);

    const ok = await user.client.post('/api/auth/two-factor/verify-totp', { code: totp(secret) });
    expect(ok.status).toBe(200);
    expect((await api.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).twoFactorEnabled).toBe(true);
    expect((await api.prisma.twoFactor.findUniqueOrThrow({ where: { userId: user.userId } })).verified).toBe(true);
    const me = await user.client.get<{ data: { twoFactorEnabled: boolean } }>('/api/v1/me');
    expect(me.status).toBe(200); // the enrolling session survives
    expect(me.body.data.twoFactorEnabled).toBe(true);
    expect(await audit(user.userId)).toEqual(['user.two_factor_enrollment_started', 'user.two_factor_enabled']);
    // audit never holds secrets or codes
    const rows = await api.prisma.auditLog.findMany({ where: { actorUserId: user.userId } });
    expect(JSON.stringify(rows)).not.toContain(secret);
  });

  it("enabling ends the account's other sessions (they predate the second factor)", async () => {
    const user = await createVerifiedUser(api, 'tf-sessions');
    const other = signInWithPassword(user.email);
    expect((await other.request).status).toBe(200);
    expect((await other.client.get('/api/v1/me')).status).toBe(200);
    await enrollTotp(user.client);
    expect((await other.client.get('/api/v1/me')).status).toBe(401);
    expect((await user.client.get('/api/v1/me')).status).toBe(200);
  });

  it('sign-in challenge: password alone yields no session; a valid code completes it; the challenge is single-use', async () => {
    const user = await createVerifiedUser(api, 'tf-signin');
    const { secret } = await enrollTotp(user.client);

    const { client, request } = signInWithPassword(user.email);
    const first = await request;
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ twoFactorRedirect: true, twoFactorMethods: ['totp'] });
    expect(client.sessionCookie).toBeUndefined();
    expect((await client.get('/api/v1/me')).status).toBe(401);

    const wrong = await client.post<AuthErr>('/api/auth/two-factor/verify-totp', { code: wrongCode(secret) });
    expect(wrong.status).toBe(401);
    expect(client.sessionCookie).toBeUndefined();

    const ok = await client.post('/api/auth/two-factor/verify-totp', { code: totp(secret) });
    expect(ok.status).toBe(200);
    expect(client.sessionCookie).toBeDefined();
    expect((await client.get('/api/v1/me')).status).toBe(200);

    // the challenge cookie was consumed: it can not mint a second session
    const replay = new HttpClient(api.base, api.config.APP_URL);
    const again = await replay.post<AuthErr>('/api/auth/two-factor/verify-totp', { code: totp(secret) });
    expect(again.status).toBe(401);
    expect(replay.sessionCookie).toBeUndefined();
  });

  it('"trust this device" is never honoured: every sign-in asks for the second factor again', async () => {
    const user = await createVerifiedUser(api, 'tf-trust');
    const { secret } = await enrollTotp(user.client);
    const { client, request } = signInWithPassword(user.email);
    await request;
    const ok = await client.post('/api/auth/two-factor/verify-totp', { code: totp(secret), trustDevice: true });
    expect(ok.status).toBe(200);
    expect([...client.cookies.keys()].some((k) => k.includes('trust_device'))).toBe(false);
    const again = await client.post<{ twoFactorRedirect?: boolean }>('/api/auth/sign-in/email', {
      email: user.email,
      password: PASSWORD,
    });
    expect(again.body.twoFactorRedirect).toBe(true);
  });

  it('backup codes: each works once, use is audited, regeneration invalidates the old set', async () => {
    const user = await createVerifiedUser(api, 'tf-backup');
    const { backupCodes } = await enrollTotp(user.client);
    const code = backupCodes[0]!;

    const a = signInWithPassword(user.email);
    await a.request;
    const used = await a.client.post('/api/auth/two-factor/verify-backup-code', { code });
    expect(used.status).toBe(200);
    expect(a.client.sessionCookie).toBeDefined();

    const b = signInWithPassword(user.email);
    await b.request;
    const reuse = await b.client.post<AuthErr>('/api/auth/two-factor/verify-backup-code', { code });
    expect(reuse.status).toBe(401);
    expect(reuse.body.code).toBe('INVALID_BACKUP_CODE');
    expect(b.client.sessionCookie).toBeUndefined();
    expect((await b.client.post('/api/auth/two-factor/verify-backup-code', { code: backupCodes[1] })).status).toBe(200);
    expect((await audit(user.userId)).filter((x) => x === 'user.two_factor_backup_code_used')).toHaveLength(2);

    const regen = await a.client.post<{ backupCodes: string[] }>('/api/auth/two-factor/generate-backup-codes', {
      password: PASSWORD,
    });
    expect(regen.status).toBe(200);
    expect(regen.body.backupCodes).toHaveLength(10);
    const c = signInWithPassword(user.email);
    await c.request;
    expect((await c.client.post('/api/auth/two-factor/verify-backup-code', { code: backupCodes[2] })).status).toBe(401);
    expect(await audit(user.userId)).toContain('user.two_factor_backup_codes_regenerated');
  });

  it('disable needs the password AND a current code (or a backup code); it is audited', async () => {
    const user = await createVerifiedUser(api, 'tf-disable');
    const { secret } = await enrollTotp(user.client);

    const noCode = await user.client.post<AuthErr>('/api/auth/two-factor/disable', { password: PASSWORD });
    expect(noCode.status).toBe(400);
    expect(noCode.body.code).toBe('TWO_FACTOR_CODE_REQUIRED');
    const badPassword = await user.client.post<AuthErr>('/api/auth/two-factor/disable', {
      password: 'wrong-password-123',
      code: totp(secret),
    });
    expect(badPassword.status).toBe(400);
    const badCode = await user.client.post<AuthErr>('/api/auth/two-factor/disable', {
      password: PASSWORD,
      code: wrongCode(secret),
    });
    expect(badCode.status).toBe(401);
    expect((await api.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).twoFactorEnabled).toBe(true);

    const ok = await user.client.post('/api/auth/two-factor/disable', { password: PASSWORD, code: totp(secret) });
    expect(ok.status).toBe(200);
    expect((await api.prisma.user.findUniqueOrThrow({ where: { id: user.userId } })).twoFactorEnabled).toBe(false);
    expect(await api.prisma.twoFactor.count({ where: { userId: user.userId } })).toBe(0);
    expect((await signInWithPassword(user.email).request).body.twoFactorRedirect).toBeUndefined();
    expect(await audit(user.userId)).toEqual([
      'user.two_factor_enrollment_started',
      'user.two_factor_enabled',
      'user.two_factor_disabled',
    ]);

    // a backup code also authorises disabling
    const second = await createVerifiedUser(api, 'tf-disable-bc');
    const enrolled = await enrollTotp(second.client);
    const viaBackup = await second.client.post('/api/auth/two-factor/disable', {
      password: PASSWORD,
      code: enrolled.backupCodes[0],
    });
    expect(viaBackup.status).toBe(200);
  });

  it('failed attempts are bounded: the challenge dies after 5 wrong codes', async () => {
    const user = await createVerifiedUser(api, 'tf-attempts');
    const { secret } = await enrollTotp(user.client);
    const { client, request } = signInWithPassword(user.email);
    await request;
    for (let i = 0; i < 5; i++)
      expect((await client.post('/api/auth/two-factor/verify-totp', { code: wrongCode(secret) })).status).toBe(401);
    const blocked = await client.post<AuthErr>('/api/auth/two-factor/verify-totp', { code: totp(secret) });
    expect(blocked.status).toBe(400);
    expect(blocked.body.code).toBe('TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE');
    expect(client.sessionCookie).toBeUndefined();
  });

  it('platform roles: /admin/* answers 403 TWO_FACTOR_REQUIRED until 2FA is enrolled; /me stays reachable', async () => {
    for (const platformRole of ['PLATFORM_ADMIN', 'PLATFORM_SUPPORT'] as const) {
      const user = await createVerifiedUser(api, `tf-${platformRole.toLowerCase()}`);
      await api.prisma.user.update({ where: { id: user.userId }, data: { platformRole } });
      // fresh session: the role is read at sign-in (cached sessions carry the old role)
      const fresh = signInWithPassword(user.email);
      await fresh.request;
      user.client = fresh.client;
      const blocked = await user.client.get<Err>('/api/v1/admin/organizations');
      expect(blocked.status).toBe(403);
      expect(blocked.body.error.code).toBe('TWO_FACTOR_REQUIRED');
      expect(blocked.body.error.meta).toMatchObject({ reason: 'platform_role' });
      expect((await user.client.get('/api/v1/me')).status).toBe(200);
      await enrollTotp(user.client);
      expect((await user.client.get('/api/v1/admin/organizations')).status).toBe(200);
      // password-only sign-in has no session → no admin access
      const { client, request } = signInWithPassword(user.email);
      await request;
      expect((await client.get<Err>('/api/v1/admin/organizations')).status).toBe(401);
    }
    // an ordinary user still gets PLATFORM_ROLE_REQUIRED (role check first)
    const plain = await createVerifiedUser(api, 'tf-plain');
    expect((await plain.client.get<Err>('/api/v1/admin/organizations')).body.error.code).toBe('PLATFORM_ROLE_REQUIRED');
    // disabling 2FA of a platform admin locks the admin area again
    const admin = await createVerifiedUser(api, 'tf-admin-off', { platformRole: 'PLATFORM_ADMIN' });
    expect((await admin.client.get('/api/v1/admin/organizations')).status).toBe(200);
    const off = await admin.client.post('/api/auth/two-factor/disable', {
      password: PASSWORD,
      code: totp(admin.totpSecret!),
    });
    expect(off.status).toBe(200);
    expect((await admin.client.get<Err>('/api/v1/admin/organizations')).body.error.code).toBe('TWO_FACTOR_REQUIRED');
  });

  describe('organization setting security.require_2fa', () => {
    let org: TestOrg;
    beforeAll(async () => {
      org = await createOrg(api, 'tf-org');
      orgIds.push(org.orgId);
    });

    it('an owner without 2FA can not require it (lock-out guard); with 2FA they can', async () => {
      const refused = await org.owner.client.patch<Err>(`${org.base}/settings`, { 'security.require_2fa': true });
      expect(refused.status).toBe(422);
      expect(refused.body.error.meta).toMatchObject({ rule: 'TWO_FACTOR_REQUIRED_FOR_ACTOR' });
      await enrollTotp(org.owner.client);
      const ok = await org.owner.client.patch(`${org.base}/settings`, { 'security.require_2fa': true });
      expect(ok.status).toBe(200);
    });

    it('members without 2FA get 403 TWO_FACTOR_REQUIRED on tenant routes; allowed routes and enrollment stay open', async () => {
      const member = await addMember(api, org, 'tf-org-member', ['admin']);
      for (const path of [`${org.base}`, `${org.base}/context`, `${org.base}/members`, `${org.base}/roles`]) {
        const res = await member.client.get<Err>(path);
        expect([path, res.status, res.body.error?.code]).toEqual([path, 403, 'TWO_FACTOR_REQUIRED']);
        expect(res.body.error.meta).toMatchObject({ reason: 'organization' });
      }
      // user-level routes and the settings (lock-out escape hatch) are not blocked
      expect((await member.client.get('/api/v1/me')).status).toBe(200);
      expect((await member.client.get('/api/v1/me/organizations')).status).toBe(200);
      expect((await member.client.get(`${org.base}/settings`)).status).toBe(200);
      // the owner (who has 2FA) is unaffected
      expect((await org.owner.client.get(`${org.base}/context`)).status).toBe(200);

      await enrollTotp(member.client);
      expect((await member.client.get(`${org.base}/context`)).status).toBe(200);
      expect((await member.client.get(`${org.base}/members`)).status).toBe(200);
    });

    it('turning the requirement off restores access at once', async () => {
      const member = await addMember(api, org, 'tf-org-member2');
      expect((await member.client.get<Err>(`${org.base}/context`)).status).toBe(403);
      const off = await org.owner.client.patch(`${org.base}/settings`, { 'security.require_2fa': false });
      expect(off.status).toBe(200);
      expect((await member.client.get(`${org.base}/context`)).status).toBe(200);
    });
  });

  it('internal authz/resolve reports twoFactorEnabled / requireTwoFactor for billing-service', async () => {
    const org = await createOrg(api, 'tf-internal');
    orgIds.push(org.orgId);
    const { OrganizationInternalService } =
      await import('../modules/organizations/application/organization-internal.service.js');
    const internal = api.app.get(OrganizationInternalService);
    const before = await internal.resolvePrincipal({
      cookieHeader: org.owner.client.cookieHeader,
      organizationId: org.orgId,
    });
    expect(before).toMatchObject({
      authenticated: true,
      user: { twoFactorEnabled: false },
      organization: { requireTwoFactor: false },
    });
    await enrollTotp(org.owner.client);
    await org.owner.client.patch(`${org.base}/settings`, { 'security.require_2fa': true });
    const after = await internal.resolvePrincipal({
      cookieHeader: org.owner.client.cookieHeader,
      organizationId: org.orgId,
    });
    expect(after).toMatchObject({ user: { twoFactorEnabled: true }, organization: { requireTwoFactor: true } });
  });
});

describe('two-factor rate limiting (integration)', () => {
  let api: TestCoreApi;
  beforeAll(async () => {
    api = await startCoreApi({ AUTH_RATE_LIMIT_ENABLED: 'true' });
  });
  afterAll(async () => {
    await api?.close();
  });

  it('limits /two-factor/* verification attempts per client (429)', async () => {
    const ip = `198.51.100.${Math.floor(Math.random() * 250) + 1}`;
    const verify = () =>
      fetch(`${api.base}/api/auth/two-factor/verify-totp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: api.config.APP_URL, 'x-forwarded-for': ip },
        body: JSON.stringify({ code: '000000' }),
      });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await verify()).status);
    expect(statuses.slice(0, 3).every((s) => s === 401)).toBe(true);
    expect(statuses.slice(3)).toContain(429);
  });
});

describe('breached-password check (integration, mocked range API)', () => {
  let api: TestCoreApi;
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const BREACHED = 'password-that-was-breached-1';
  const sha1 = (v: string) => createHash('sha1').update(v).digest('hex').toUpperCase();
  let mode: 'ok' | 'down' | 'error' = 'ok';

  beforeAll(async () => {
    const mockFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      if (mode === 'down') throw new TypeError('network down');
      if (mode === 'error') return new Response('boom', { status: 503 });
      const prefix = String(input).split('/').pop()!;
      const body = sha1(BREACHED).startsWith(prefix)
        ? `${sha1(BREACHED).slice(5)}:42\r\n0000000000000000000000000000000000A:0\r\n`
        : '0000000000000000000000000000000000B:0\r\n';
      return new Response(body, { status: 200 });
    }) as typeof fetch;
    api = await startCoreApi({ AUTH_BREACHED_PASSWORD_CHECK: 'on' }, { breachedFetch: mockFetch });
  });
  afterAll(async () => {
    await api?.close();
  });
  beforeEach(() => {
    mode = 'ok';
    calls.length = 0;
  });

  const signUp = (email: string, password: string) =>
    new HttpClient(api.base, api.config.APP_URL).post<{ code?: string; user?: { id: string } }>(
      '/api/auth/sign-up/email',
      { email, password, name: 'Pwned Tester' },
    );

  it('rejects a breached password on sign-up and sends only the 5-char SHA-1 prefix', async () => {
    const res = await signUp(`it-pwn-${Date.now()}@example.test`, BREACHED);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PASSWORD_COMPROMISED');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.pwnedpasswords.com/range/${sha1(BREACHED).slice(0, 5)}`);
    expect(calls[0]!.headers['Add-Padding']).toBe('true');
    expect(calls[0]!.url).not.toContain(sha1(BREACHED).slice(5));
  });

  it('accepts a password that is not in the range response', async () => {
    const res = await signUp(`it-pwn-ok-${Date.now()}@example.test`, PASSWORD);
    expect(res.status).toBe(200);
  });

  it('rejects a breached new password on change and on reset', async () => {
    const user = await createVerifiedUser(api, 'pwn-change');
    const change = await user.client.post<AuthErr>('/api/auth/change-password', {
      currentPassword: PASSWORD,
      newPassword: BREACHED,
    });
    expect(change.status).toBe(400);
    expect(change.body.code).toBe('PASSWORD_COMPROMISED');
    // the password was not changed
    const stillOld = await new HttpClient(api.base, api.config.APP_URL).post('/api/auth/sign-in/email', {
      email: user.email,
      password: PASSWORD,
    });
    expect(stillOld.status).toBe(200);

    const reset = await new HttpClient(api.base, api.config.APP_URL).post<AuthErr>('/api/auth/reset-password', {
      newPassword: BREACHED,
      token: 'irrelevant',
    });
    expect(reset.status).toBe(400);
    expect(reset.body.code).toBe('PASSWORD_COMPROMISED');
  });

  it('fails open when the range API is unreachable or errors', async () => {
    mode = 'down';
    expect((await signUp(`it-pwn-down-${Date.now()}@example.test`, BREACHED)).status).toBe(200);
    mode = 'error';
    expect((await signUp(`it-pwn-err-${Date.now()}@example.test`, BREACHED)).status).toBe(200);
  });
});
