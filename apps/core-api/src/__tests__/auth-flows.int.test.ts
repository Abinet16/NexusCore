/**
 * P3-1 / P3-2 / P3-4 integration (real AppModule + Postgres + Redis + Mailpit):
 *   register → verification email in Mailpit → verify → session → /me → login → sessions → logout,
 *   password reset (email → token → new password; old sessions revoked),
 *   single-session revoke effective on the very next request (+ sess:revoked marker),
 *   revoke-all bumps user:ver, disabled user blocked (sessions gone, sign-in 403) and re-enabled,
 *   profile update refreshes Better Auth's cached session user, default-deny SessionGuard.
 * Email delivery runs the worker's `notification.deliver-email` consumer code against Mailpit.
 */
import { REDIS_KEYS } from '@nexuscore/contracts';
import { hashSessionToken } from '@nexuscore/service-kit';

import {
  createVerifiedUser,
  deliverPendingEmails,
  firstUrl,
  HttpClient,
  PASSWORD,
  startCoreApi,
  type TestCoreApi,
  uniqueEmail,
  waitForEmail,
} from './support/test-app.js';

const pathOf = (url: string) => {
  const u = new URL(url);
  return `${u.pathname}${u.search}`;
};
const tokenOf = (cookie: string | undefined): string => {
  if (!cookie) throw new Error('no session cookie');
  const value = decodeURIComponent(cookie);
  return value.slice(0, value.lastIndexOf('.'));
};

describe('authentication flows (integration)', () => {
  let api: TestCoreApi;
  const createdEmails: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi();
  });

  afterAll(async () => {
    if (!api) return;
    await api.prisma.outboxEvent.deleteMany({
      where: {
        type: { in: ['notification.email_requested', 'user.updated'] },
        aggregateType: { in: ['user', 'email'] },
        OR: createdEmails.map((e) => ({ payload: { path: ['payload', 'to'], equals: e } })),
      },
    });
    await api.close();
  });

  it('rejects unauthenticated requests by default (SessionGuard) with the error envelope', async () => {
    const res = await new HttpClient(api.base, api.config.APP_URL).get<{ error: { code: string } }>('/api/v1/me');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHENTICATED');
    // public routes stay public
    expect((await fetch(`${api.base}/health/live`)).status).toBe(200);
  });

  it('register → verification email → verify → session → /me → login → sessions → logout', async () => {
    const email = uniqueEmail('register');
    createdEmails.push(email.toLowerCase());
    const browser = new HttpClient(api.base, api.config.APP_URL);

    const signUp = await browser.post<{
      token: string | null;
      user: { id: string; email: string; emailVerified: boolean };
    }>('/api/auth/sign-up/email', {
      email,
      password: PASSWORD,
      name: 'Ada Lovelace',
      callbackURL: '/select-organization',
    });
    expect(signUp.status).toBe(200);
    expect(signUp.body.token).toBeNull(); // requireEmailVerification: no session before verification
    expect(signUp.body.user).toMatchObject({ email: email.toLowerCase(), emailVerified: false });
    const userId = signUp.body.user.id;
    const row = await api.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(row).toMatchObject({ email: email.toLowerCase(), platformRole: 'USER', disabledAt: null });
    expect(userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/); // DB/Prisma UUIDv7, not a Better Auth id

    // unverified users can not sign in
    const early = await new HttpClient(api.base, api.config.APP_URL).post<{ code: string }>('/api/auth/sign-in/email', {
      email,
      password: PASSWORD,
    });
    expect(early.status).toBe(403);
    expect(early.body.code).toBe('EMAIL_NOT_VERIFIED');

    // the verification email went through the outbox → deliver-email consumer → SMTP (Mailpit)
    expect(await deliverPendingEmails(api.prisma, email)).toBeGreaterThanOrEqual(1);
    const mail = await waitForEmail(email, /Verify your email/);
    const verifyUrl = firstUrl(mail.text);
    expect(verifyUrl.startsWith(`${api.config.BETTER_AUTH_URL}/api/auth/verify-email?token=`)).toBe(true);
    // one-time link scrubbed from the outbox row after delivery
    const delivered = await api.prisma.outboxEvent.findFirstOrThrow({
      where: {
        type: 'notification.email_requested',
        payload: { path: ['payload', 'to'], equals: email.toLowerCase() },
      },
    });
    expect((delivered.payload as { payload: { data: unknown } }).payload.data).toBe('[delivered]');

    const verify = await browser.get(pathOf(verifyUrl));
    expect(verify.status).toBe(302); // redirect to callbackURL, session cookie set (autoSignInAfterVerification)
    expect(verify.headers.get('location')).toContain('/select-organization');
    expect(browser.sessionCookie).toBeDefined();

    const me = await browser.get<{
      data: {
        user: { id: string; email: string };
        platformRole: string;
        emailVerified: boolean;
        twoFactorEnabled: boolean;
      };
    }>('/api/v1/me');
    expect(me.status).toBe(200);
    expect(me.body.data).toEqual({
      user: { id: userId, name: 'Ada Lovelace', email: email.toLowerCase(), image: null },
      platformRole: 'user',
      emailVerified: true,
      twoFactorEnabled: false,
    });

    // login from a second device (mixed-case email is normalised)
    const laptop = new HttpClient(api.base, api.config.APP_URL);
    const login = await laptop.post('/api/auth/sign-in/email', { email: email.toUpperCase(), password: PASSWORD });
    expect(login.status).toBe(200);
    const sessions = await laptop.get<{ token: string }[]>('/api/auth/list-sessions');
    expect(sessions.status).toBe(200);
    expect(sessions.body).toHaveLength(2);
    expect(await api.prisma.session.count({ where: { userId } })).toBe(2);

    // logout ends that session immediately (DB row, Redis cache) and publishes the cross-service marker
    const laptopToken = tokenOf(laptop.sessionCookie);
    const stale = laptop.clone();
    expect((await laptop.post('/api/auth/sign-out')).status).toBe(200);
    expect((await stale.get('/api/v1/me')).status).toBe(401);
    expect(await api.redis.get(REDIS_KEYS.revokedSession(hashSessionToken(laptopToken)))).toBe('1');
    expect((await browser.get('/api/v1/me')).status).toBe(200);
  });

  it('password reset: email → token → new password; old password and old sessions stop working', async () => {
    const { client: oldSession, email, userId } = await createVerifiedUser(api, 'reset');
    createdEmails.push(email);
    expect((await oldSession.get('/api/v1/me')).status).toBe(200);

    const anon = new HttpClient(api.base, api.config.APP_URL);
    const request = await anon.post('/api/auth/request-password-reset', { email, redirectTo: '/reset-password' });
    expect(request.status).toBe(200);
    // unknown emails get the same answer (no account enumeration)
    const unknown = await anon.post('/api/auth/request-password-reset', {
      email: uniqueEmail('nobody'),
      redirectTo: '/reset-password',
    });
    expect(unknown.status).toBe(200);

    expect(await deliverPendingEmails(api.prisma, email)).toBe(1);
    const mail = await waitForEmail(email, /Reset your NexusCore password/);
    const resetUrl = new URL(firstUrl(mail.text));
    const token = resetUrl.pathname.split('/').pop()!;
    expect(resetUrl.pathname).toBe(`/api/auth/reset-password/${token}`);

    const newPassword = 'an-entirely-new-passphrase';
    const reset = await anon.post('/api/auth/reset-password', { newPassword, token });
    expect(reset.status).toBe(200);
    // single use
    expect((await anon.post('/api/auth/reset-password', { newPassword: 'yet-another-passphrase', token })).status).toBe(
      400,
    );

    expect((await oldSession.get('/api/v1/me')).status).toBe(401); // revokeSessionsOnPasswordReset
    expect(await api.prisma.session.count({ where: { userId } })).toBe(0);
    expect((await anon.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(401);
    const fresh = new HttpClient(api.base, api.config.APP_URL);
    expect((await fresh.post('/api/auth/sign-in/email', { email, password: newPassword })).status).toBe(200);
    expect((await fresh.get('/api/v1/me')).status).toBe(200);
  });

  it('revoking one session takes effect on the next request; revoke-all bumps user:ver', async () => {
    const { client: phone, email, userId } = await createVerifiedUser(api, 'revoke');
    createdEmails.push(email);
    const desktop = new HttpClient(api.base, api.config.APP_URL);
    expect((await desktop.post('/api/auth/sign-in/email', { email, password: PASSWORD })).status).toBe(200);
    const desktopToken = tokenOf(desktop.sessionCookie);
    expect((await desktop.get('/api/v1/me')).status).toBe(200); // warm Redis session cache

    const revoke = await phone.post('/api/auth/revoke-session', { token: desktopToken });
    expect(revoke.status).toBe(200);
    expect((await desktop.get('/api/v1/me')).status).toBe(401);
    expect(await api.redis.get(REDIS_KEYS.revokedSession(hashSessionToken(desktopToken)))).toBe('1');
    expect((await phone.get('/api/v1/me')).status).toBe(200);

    const before = Number((await api.redis.get(REDIS_KEYS.userVersion(userId))) ?? 0);
    expect((await phone.post('/api/auth/revoke-sessions')).status).toBe(200);
    expect((await phone.get('/api/v1/me')).status).toBe(401);
    expect(Number(await api.redis.get(REDIS_KEYS.userVersion(userId)))).toBe(before + 1);
  });

  it('platform admin disables a user: sessions revoked at once, sign-in blocked; enable restores access', async () => {
    const admin = await createVerifiedUser(api, 'admin', { platformRole: 'PLATFORM_ADMIN' });
    const victim = await createVerifiedUser(api, 'victim');
    const bystander = await createVerifiedUser(api, 'bystander');
    createdEmails.push(admin.email, victim.email, bystander.email);
    expect((await victim.client.get('/api/v1/me')).status).toBe(200);

    // only platform admins may call /admin/*
    const forbidden = await bystander.client.post<{ error: { code: string } }>(
      `/api/v1/admin/users/${victim.userId}/disable`,
    );
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.error.code).toBe('PLATFORM_ROLE_REQUIRED');
    // admins cannot disable themselves
    expect((await admin.client.post(`/api/v1/admin/users/${admin.userId}/disable`)).status).toBe(422);

    const userVerBefore = Number((await api.redis.get(REDIS_KEYS.userVersion(victim.userId))) ?? 0);
    const disabled = await admin.client.post<{ data: { disabledAt: string | null; revokedSessions: number } }>(
      `/api/v1/admin/users/${victim.userId}/disable`,
    );
    expect(disabled.status).toBe(200);
    expect(disabled.body.data.disabledAt).not.toBeNull();
    expect(disabled.body.data.revokedSessions).toBe(1);

    expect((await victim.client.get('/api/v1/me')).status).toBe(401);
    expect(await api.prisma.session.count({ where: { userId: victim.userId } })).toBe(0);
    expect(Number(await api.redis.get(REDIS_KEYS.userVersion(victim.userId)))).toBeGreaterThan(userVerBefore);
    const blocked = await new HttpClient(api.base, api.config.APP_URL).post<{ code: string }>(
      '/api/auth/sign-in/email',
      { email: victim.email, password: PASSWORD },
    );
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('ACCOUNT_DISABLED');
    const audit = await api.prisma.auditLog.findFirst({
      where: { action: 'platform.user_disabled', resourceId: victim.userId },
    });
    expect(audit).toMatchObject({ actorType: 'PLATFORM_ADMIN', actorUserId: admin.userId, organizationId: null });

    expect((await admin.client.post(`/api/v1/admin/users/${victim.userId}/enable`)).status).toBe(200);
    const again = new HttpClient(api.base, api.config.APP_URL);
    expect((await again.post('/api/auth/sign-in/email', { email: victim.email, password: PASSWORD })).status).toBe(200);
    expect((await again.get('/api/v1/me')).status).toBe(200);
  });

  it('PATCH /me updates the profile, audits it and refreshes the cached Better Auth session user', async () => {
    const { client, email, userId } = await createVerifiedUser(api, 'profile');
    createdEmails.push(email);
    const res = await client.patch<{ data: { name: string } }>('/api/v1/me', { name: 'Grace Hopper' });
    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('Grace Hopper');
    const session = await client.get<{ user: { name: string } }>('/api/auth/get-session');
    expect(session.body.user.name).toBe('Grace Hopper');
    expect(await api.prisma.auditLog.count({ where: { action: 'user.profile_updated', resourceId: userId } })).toBe(1);
    expect(await api.prisma.outboxEvent.count({ where: { type: 'user.updated', aggregateId: userId } })).toBe(1);

    const invalid = await client.patch<{ error: { code: string } }>('/api/v1/me', { email: 'x@y.z' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error.code).toBe('VALIDATION_FAILED');
    await api.prisma.outboxEvent.deleteMany({ where: { type: 'user.updated', aggregateId: userId } });
  });
});
