/**
 * P4-10 — core-api internal APIs (API-CONTRACTS §8) on the internal listener with real service tokens:
 * POST /internal/v1/authz/resolve, GET organizations/:id, /usage-gauges, /billing-contacts; scope matrix.
 */
import { randomUUID } from 'node:crypto';

import { ServiceTokenSigner, signClaims } from '@nexuscore/service-kit';

import type { AuthzCacheStats } from '../modules/authorization/application/permission-set.cache.js';

import { addMember, cleanupOrgs, createOrg, systemRoleId, type TestOrg } from './support/rbac.js';
import { makeServiceKey, startCoreApi, type TestCoreApi, uniqueEmail } from './support/test-app.js';

const billingKey = makeServiceKey();
const workerKey = makeServiceKey();

describe('core internal APIs (P4-10)', () => {
  let api: TestCoreApi;
  let org: TestOrg;

  beforeAll(async () => {
    api = await startCoreApi({
      SERVICE_TRUSTED_KEYS: JSON.stringify({
        'billing-service': { [billingKey.kid]: billingKey.publicPem },
        worker: { [workerKey.kid]: workerKey.publicPem },
      }),
    });
    org = await createOrg(api, 'internal');
  });

  afterAll(async () => {
    if (!api) return;
    await cleanupOrgs(api, [org.orgId]);
    await api.close();
  });

  const call = async <T>(
    as: 'billing-service' | 'worker',
    scope: string[],
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: { data: T; error?: { code: string } } }> => {
    const key = as === 'billing-service' ? billingKey : workerKey;
    const token = new ServiceTokenSigner(as, key.privateKey).sign({ aud: 'core-api', scope: scope as never });
    const res = await fetch(`${api.internal}/internal/v1${path}`, {
      method,
      headers: { authorization: `Service ${token}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: res.status, body: (await res.json()) as never };
  };

  it('authz/resolve: owner gets user, versions and the compiled set (owner = all permissions)', async () => {
    const res = await call<Record<string, unknown>>('billing-service', ['authz:resolve'], 'POST', '/authz/resolve', {
      cookieHeader: org.owner.client.cookieHeader,
      organizationId: org.orgId,
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      authenticated: true,
      user: { id: org.owner.userId, email: org.owner.email, platformRole: 'user', emailVerified: true },
      sessionTokenHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      userVersion: expect.any(Number),
      organization: {
        id: org.orgId,
        status: 'active',
        membership: { id: org.ownerMembershipId, status: 'active', roleKeys: ['owner'], isOwner: true },
        permissions: { orgDenies: [], nextExpiry: null },
      },
    });
    const perms = (res.body.data as { organization: { permissions: { orgGrants: string[] } } }).organization
      .permissions;
    expect(perms.orgGrants).toEqual(expect.arrayContaining(['billing.manage', 'billing.read']));
  });

  it('authz/resolve: member set honours deny overrides; no org; unknown org; no/invalid session', async () => {
    const m = await addMember(api, org, 'internal-member', ['billing_manager']);
    await org.owner.client.put(`${org.base}/members/${m.membershipId}/overrides`, {
      permissionKey: 'billing.manage',
      effect: 'deny',
    });
    const res = await call<{ organization: { permissions: { orgGrants: string[]; orgDenies: string[] } } }>(
      'billing-service',
      ['authz:resolve'],
      'POST',
      '/authz/resolve',
      { cookieHeader: m.client.cookieHeader, organizationId: org.orgId },
    );
    expect(res.body.data.organization.permissions.orgDenies).toEqual(['billing.manage']);
    const noOrg = await call<Record<string, unknown>>('billing-service', ['authz:resolve'], 'POST', '/authz/resolve', {
      cookieHeader: m.client.cookieHeader,
    });
    expect(noOrg.body.data).not.toHaveProperty('organization');
    const unknown = await call<Record<string, unknown>>(
      'billing-service',
      ['authz:resolve'],
      'POST',
      '/authz/resolve',
      {
        cookieHeader: m.client.cookieHeader,
        organizationId: randomUUID(),
      },
    );
    expect(unknown.body.data.organization).toBeNull();
    const anon = await call<Record<string, unknown>>('billing-service', ['authz:resolve'], 'POST', '/authz/resolve', {
      cookieHeader: 'better-auth.session_token=forged.signature',
    });
    expect(anon.body.data).toEqual({ authenticated: false });
  });

  it('scope matrix: worker may not call authz/resolve; missing scope → 401; not on the public port', async () => {
    // the worker's signer refuses out-of-matrix scopes, so forge the claims with the worker's real key
    expect(() =>
      new ServiceTokenSigner('worker', workerKey.privateKey).sign({ aud: 'core-api', scope: ['authz:resolve'] }),
    ).toThrow();
    const now = Math.floor(Date.now() / 1000);
    const forged = signClaims(
      { iss: 'worker', aud: 'core-api', iat: now, exp: now + 30, jti: randomUUID(), scope: ['authz:resolve'] },
      workerKey.privateKey,
      workerKey.kid,
    );
    const res = await fetch(`${api.internal}/internal/v1/authz/resolve`, {
      method: 'POST',
      headers: { authorization: `Service ${forged}`, 'content-type': 'application/json' },
      body: JSON.stringify({ cookieHeader: '' }),
    });
    expect(res.status).toBe(401);
    const noScope = await call('billing-service', [], 'POST', '/authz/resolve', { cookieHeader: '' });
    expect(noScope.status).toBe(401);
    expect((await fetch(`${api.base}/internal/v1/organizations/${org.orgId}`)).status).toBe(404);
  });

  it('organization summary, usage gauges (members + pending invitations) and billing contacts', async () => {
    const summary = await call<Record<string, unknown>>(
      'worker',
      ['organizations:read'],
      'GET',
      `/organizations/${org.orgId}`,
    );
    expect(summary.status).toBe(200);
    expect(summary.body.data).toMatchObject({ id: org.orgId, name: 'Org internal', status: 'active' });
    expect((await call('worker', ['organizations:read'], 'GET', `/organizations/${randomUUID()}`)).status).toBe(404);

    await org.owner.client.post(`${org.base}/invitations`, {
      email: uniqueEmail('internal-pending'),
      roleIds: [await systemRoleId(api, 'member')],
    });
    const members = await api.prisma.membership.count({ where: { organizationId: org.orgId, status: 'ACTIVE' } });
    const gauges = await call<{ gauges: Record<string, number> }>(
      'billing-service',
      ['organizations:read'],
      'GET',
      `/organizations/${org.orgId}/usage-gauges`,
    );
    expect(gauges.body.data.gauges).toEqual({ 'limit.members': members + 1, 'limit.installed_modules': 0 });

    const bm = await addMember(api, org, 'internal-billing', ['billing_manager']);
    await addMember(api, org, 'internal-plain', ['member']);
    const contacts = await call<{ contacts: { userId: string }[] }>(
      'billing-service',
      ['organizations:read'],
      'GET',
      `/organizations/${org.orgId}/billing-contacts`,
    );
    const ids = contacts.body.data.contacts.map((c) => c.userId);
    expect(ids).toEqual(expect.arrayContaining([org.owner.userId, bm.userId]));
    // the member from the previous test has billing_manager but a DENY on billing.manage → excluded
    expect(ids).toHaveLength(2);
  });

  it('stats/authz-cache: service-token only; counts the Redis lookups of permission-set resolution', async () => {
    const stats = (await call<AuthzCacheStats>('billing-service', [], 'GET', '/stats/authz-cache')).body.data;
    expect(stats.set).toEqual({
      hits: expect.any(Number),
      misses: expect.any(Number),
      errors: 0,
      hitRatio: expect.anything(),
    });

    // two requests of the same member: the first may miss, the second must hit (version-keyed key already written)
    await org.owner.client.get(`${org.base}/members`);
    const before = (await call<AuthzCacheStats>('billing-service', [], 'GET', '/stats/authz-cache')).body.data;
    await org.owner.client.get(`${org.base}/members`);
    const after = (await call<AuthzCacheStats>('billing-service', [], 'GET', '/stats/authz-cache')).body.data;
    expect(after.set.hits).toBe(before.set.hits + 1);
    expect(after.set.misses).toBe(before.set.misses);

    const anonymous = await fetch(`${api.internal}/internal/v1/stats/authz-cache`);
    expect(anonymous.status).toBe(401);
  });
});
