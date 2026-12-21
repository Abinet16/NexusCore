/**
 * P11-1 — SECURITY §4 gap tests and pen-test regressions for core-api (see docs/SECURITY-TEST-MATRIX.md):
 *   #2  a tampered `ui.last_organization_id` user setting never grants (or hints at) another org
 *   #10 sensitive information exposure: no tokens / hashes / secrets / internals in responses
 *   §3.1 session cookie flags (HttpOnly, SameSite=Lax, Path=/, 7 days, Secure + __Secure- prefix when on)
 *   §3.2 CSRF: cookie-authenticated mutations from another origin are refused before any handler runs
 *   §3.10a internal routes stay unreachable (and admin routes protected) under case-variant paths
 *   §3.1 invitation-preview rate limit is per client (trusted-proxy aware)
 */
import { addMember, cleanupOrgs, createOrg, type TestOrg } from './support/rbac.js';
import {
  createVerifiedUser,
  HttpClient,
  PASSWORD,
  startCoreApi,
  type TestCoreApi,
  uniqueEmail,
} from './support/test-app.js';

type Err = { error?: { code: string; message?: string; meta?: Record<string, unknown> } };

/** Keys that must never appear anywhere in an API response. */
const FORBIDDEN_KEYS =
  /^(password|passwordHash|hash|token|tokenHash|token_hash|secret|accessToken|refreshToken|idToken|salt)$/i;
const walk = (value: unknown, path = '$'): string[] => {
  if (Array.isArray(value)) return value.flatMap((v, i) => walk(v, `${path}[${i}]`));
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => [
      ...(FORBIDDEN_KEYS.test(k) ? [`${path}.${k}`] : []),
      ...walk(v, `${path}.${k}`),
    ]);
  return [];
};
const INTERNALS = /prisma|postgres|node_modules|\bat\s+\S+\s+\(|stack|SELECT |ECONNREFUSED|sql/i;

describe('SECURITY §4 gap tests & pen-test regressions (core-api)', () => {
  let api: TestCoreApi;
  let orgA: TestOrg;
  let orgB: TestOrg;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi({ INVITATION_PREVIEW_RATE_LIMIT: '3', AUTH_TRUSTED_PROXIES: '127.0.0.1/32,::1/128' });
    orgA = await createOrg(api, 'sm-a');
    orgB = await createOrg(api, 'sm-b');
    orgIds.push(orgA.orgId, orgB.orgId);
  });

  afterAll(async () => {
    if (!api) return;
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  describe('#2 tampered ui.last_organization_id', () => {
    it('pointing the user setting at a foreign org changes nothing: still 403 NOT_A_MEMBER, no B data, B not listed', async () => {
      const alice = orgA.owner.client;
      const set = await alice.patch<{ data: Record<string, unknown> }>('/api/v1/me/settings', {
        'ui.last_organization_id': orgB.orgId,
      });
      expect(set.status).toBe(200); // it is just a UI hint (uuid-validated), never an authorization input
      for (const path of [orgB.base, `${orgB.base}/context`, `${orgB.base}/members`, `${orgB.base}/settings`]) {
        const res = await alice.get<Err>(path);
        expect({ path, status: res.status, code: res.body.error?.code }).toEqual({
          path,
          status: 403,
          code: 'NOT_A_MEMBER',
        });
        expect(JSON.stringify(res.body)).not.toContain('Org sm-b');
      }
      const mine = await alice.get<{ data: { id: string }[] }>('/api/v1/me/organizations');
      expect(mine.body.data.map((o) => o.id)).toEqual([orgA.orgId]);
      // non-uuid values are refused outright
      expect((await alice.patch('/api/v1/me/settings', { 'ui.last_organization_id': 'drop table' })).status).toBe(400);
    });
  });

  describe('#10 sensitive information exposure', () => {
    it('invitation, member, org, role and settings responses never carry tokens, hashes or secrets', async () => {
      const owner = orgA.owner.client;
      const email = uniqueEmail('sm-invitee');
      const memberRole = await api.prisma.role.findFirstOrThrow({ where: { key: 'member', organizationId: null } });
      const created = await owner.post<{ data: unknown }>(`${orgA.base}/invitations`, {
        email,
        roleIds: [memberRole.id],
      });
      expect(created.status).toBe(201);
      const member = await addMember(api, orgA, 'sm-member');
      const responses = [
        created.body,
        (await owner.get(`${orgA.base}/invitations`)).body,
        (await owner.get(`${orgA.base}/members`)).body,
        (await owner.get(`${orgA.base}/members/${member.membershipId}`)).body,
        (await owner.get(`${orgA.base}/roles`)).body,
        (await owner.get(orgA.base)).body,
        (await owner.get(`${orgA.base}/context`)).body,
        (await owner.get(`${orgA.base}/settings`)).body,
        (await owner.get(`${orgA.base}/audit-logs`)).body,
        (await owner.get('/api/v1/me')).body,
        (await owner.get('/api/v1/me/organizations')).body,
        (await owner.get('/api/v1/me/settings')).body,
      ];
      expect(responses.flatMap((r) => walk(r))).toEqual([]);
      const text = JSON.stringify(responses);
      const rawToken = await api.prisma.invitation.findFirstOrThrow({ where: { organizationId: orgA.orgId } });
      expect(text).not.toContain(rawToken.tokenHash);
      expect(text).not.toMatch(/\$2[aby]\$|scrypt|\bsalt\b/i);
    });

    it('the public preview shows a masked email and no token or hash', async () => {
      const owner = orgA.owner.client;
      const email = uniqueEmail('sm-preview');
      const memberRole = await api.prisma.role.findFirstOrThrow({ where: { key: 'member', organizationId: null } });
      await owner.post(`${orgA.base}/invitations`, { email, roleIds: [memberRole.id] });
      const { invitationTokenFor } = await import('./support/rbac.js');
      const token = await invitationTokenFor(api, email);
      const res = await fetch(`${api.base}/api/v1/public/invitations/${token}`, {
        headers: { 'x-forwarded-for': '198.51.100.250' },
      });
      const text = await res.text();
      expect(res.status).toBe(200);
      expect(text).not.toContain(token);
      expect(text).not.toContain(email.toLowerCase());
      expect(walk(JSON.parse(text))).toEqual([]);
    });

    it('errors are generic: no stack, SQL, ORM or file-path details for malformed ids, foreign ids, bad JSON and bad bodies', async () => {
      const alice = orgA.owner.client;
      const probes = [
        await alice.get<Err>(`${orgA.base}/members/not-a-uuid`),
        await alice.get<Err>(`${orgA.base}/roles/00000000-0000-0000-0000-000000000000`),
        await alice.post<Err>(`${orgA.base}/roles`, { key: "x'; drop table roles;--", name: 1 }),
        await alice.get<Err>(`${orgB.base}/members`),
        await alice.get<Err>('/api/v1/does-not-exist'),
      ];
      for (const res of probes) {
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
        const text = JSON.stringify(res.body);
        expect(text).not.toMatch(INTERNALS);
        expect(Object.keys(res.body.error ?? {}).sort()).toEqual(
          expect.arrayContaining(['code', 'message', 'requestId']),
        );
      }
      const malformed = await fetch(`${api.base}/api/v1/orgs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: api.config.APP_URL, cookie: alice.cookieHeader },
        body: '{"name": ',
      });
      expect(malformed.status).toBe(400);
      expect(await malformed.text()).not.toMatch(INTERNALS);
    });
  });

  describe('session cookie flags (SECURITY §3.1)', () => {
    const signInCookies = async (base: string, origin: string, email: string) => {
      const res = await fetch(`${base}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      expect(res.status).toBe(200);
      return res.headers.getSetCookie();
    };

    it('the session cookie is HttpOnly, SameSite=Lax, Path=/ and expires in 7 days (Secure off only for plain-http dev)', async () => {
      const user = await createVerifiedUser(api, 'sm-cookie');
      const cookies = await signInCookies(api.base, api.config.APP_URL, user.email);
      const session = cookies.find((c) => /session_token=/.test(c));
      expect(session).toBeDefined();
      expect(session).toMatch(/;\s*HttpOnly/i);
      expect(session).toMatch(/;\s*SameSite=Lax/i);
      expect(session).toMatch(/;\s*Path=\//i);
      expect(session).toMatch(/;\s*Max-Age=604800\b/i);
      expect(session).not.toMatch(/Domain=/i);
    });

    it('with secure cookies on (always in production) the cookie is Secure and __Secure- prefixed', async () => {
      const secure = await startCoreApi({ AUTH_SECURE_COOKIES: 'true' });
      try {
        const user = await createVerifiedUser(secure, 'sm-cookie-secure');
        const cookies = await signInCookies(secure.base, secure.config.APP_URL, user.email);
        const session = cookies.find((c) => /session_token=/.test(c))!;
        expect(session).toMatch(/^__Secure-/);
        expect(session).toMatch(/;\s*Secure/i);
        expect(session).toMatch(/;\s*HttpOnly/i);
        expect(session).toMatch(/;\s*SameSite=Lax/i);
      } finally {
        await secure.close();
      }
    });
  });

  describe('CSRF (SECURITY §3.2)', () => {
    it('cookie-authenticated mutations from another origin are refused with 403 and change nothing', async () => {
      const victim = await createVerifiedUser(api, 'sm-csrf');
      const attacker = new HttpClient(api.base, 'https://evil.example');
      for (const [k, v] of victim.client.cookies) attacker.cookies.set(k, v); // the browser attaches the cookie
      const before = await api.prisma.user.findUniqueOrThrow({ where: { id: victim.userId } });

      const patch = await attacker.patch<Err>('/api/v1/me', { name: 'pwned' });
      expect(patch.status).toBe(403);
      expect(patch.body.error?.meta?.reason).toBe('ORIGIN_NOT_ALLOWED');
      expect((await attacker.post('/api/v1/orgs', { name: 'Evil Org' })).status).toBe(403);
      expect((await attacker.post('/api/auth/sign-out')).status).toBe(403);
      expect((await attacker.post('/api/auth/revoke-sessions')).status).toBe(403);
      expect(
        (
          await attacker.post('/api/auth/change-password', {
            currentPassword: PASSWORD,
            newPassword: 'attacker-chosen-pass',
          })
        ).status,
      ).toBe(403);

      // a cross-site HTML form (text/plain, no Origin stripped by the browser policy) is marked by Sec-Fetch-Site
      const form = await fetch(`${api.base}/api/v1/orgs`, {
        method: 'POST',
        headers: { cookie: victim.client.cookieHeader, 'content-type': 'text/plain', 'sec-fetch-site': 'cross-site' },
        body: '{"name":"Evil Org"}',
      });
      expect(form.status).toBe(403);

      const after = await api.prisma.user.findUniqueOrThrow({ where: { id: victim.userId } });
      expect(after.name).toBe(before.name);
      expect(await api.prisma.organization.count({ where: { name: 'Evil Org' } })).toBe(0);
      expect((await victim.client.get('/api/v1/me')).status).toBe(200); // session untouched
    });

    it('the real web origin still works, and safe methods are never blocked', async () => {
      const user = await createVerifiedUser(api, 'sm-csrf-ok');
      expect((await user.client.patch('/api/v1/me', { name: 'Fine' })).status).toBe(200);
      const other = new HttpClient(api.base, 'https://evil.example');
      for (const [k, v] of user.client.cookies) other.cookies.set(k, v);
      expect((await other.get('/api/v1/me')).status).toBe(200);
    });
  });

  describe('listener gating and admin default-deny are case-insensitive', () => {
    it('/Internal/v1/* is 404 on the public port, even with a syntactically valid service token header', async () => {
      for (const path of ['/Internal/v1/ping', '/INTERNAL/v1/authz/resolve', '/internal/V1/ping']) {
        const res = await fetch(`${api.base}${path}`, { headers: { authorization: 'Service x.y.z' } });
        expect({ path, status: res.status }).toEqual({ path, status: 404 });
      }
    });

    it('/API/V1/Admin/* is still a platform route: a plain user gets 403 PLATFORM_ROLE_REQUIRED', async () => {
      const user = await createVerifiedUser(api, 'sm-admin-case');
      for (const path of [
        '/api/v1/admin/organizations',
        '/API/V1/Admin/organizations',
        '/api/v1/ADMIN/organizations',
      ]) {
        const res = await user.client.get<Err>(path);
        expect({ path, status: res.status, code: res.body.error?.code }).toEqual({
          path,
          status: 403,
          code: 'PLATFORM_ROLE_REQUIRED',
        });
      }
    });
  });

  describe('invitation preview rate limit (per client address)', () => {
    const randomIp = (prefix: string) => `${prefix}.${Math.floor(Math.random() * 200) + 20}`;
    const preview = (ip: string, token = 'A'.repeat(43)) =>
      fetch(`${api.base}/api/v1/public/invitations/${token}`, { headers: { 'x-forwarded-for': ip } });

    it('429 after the limit for one client; other clients unaffected; spoofing extra XFF entries does not mint new buckets', async () => {
      const suffix = Math.floor(Math.random() * 200) + 20;
      const ip = randomIp('203.0.113');
      const statuses: number[] = [];
      for (let i = 0; i < 4; i++) statuses.push((await preview(ip)).status);
      expect(statuses).toEqual([410, 410, 410, 429]);
      expect((await preview(randomIp('198.51.100'))).status).toBe(410);
      // the client prepends fake addresses; the right-most entry added by the trusted proxy decides
      expect((await preview(`10.9.9.${suffix}, ${ip}`)).status).toBe(429);
    });

    it('unknown and malformed tokens are indistinguishable (410, no oracle)', async () => {
      const a = await preview(randomIp('198.51.100'), 'short');
      const b = await preview(randomIp('192.0.2'), 'B'.repeat(43));
      expect([a.status, b.status]).toEqual([410, 410]);
      expect(await a.json()).toMatchObject({ error: { code: 'INVITATION_EXPIRED' } });
      expect(await b.json()).toMatchObject({ error: { code: 'INVITATION_EXPIRED' } });
    });
  });
});
