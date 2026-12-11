/**
 * P5-4 / P5-8 — SECURITY §4 #8 (subscription bypass) and the billing-down failure mode, core side, against
 * real Postgres/Redis with billing-service's internal entitlements API played by a stub that verifies core's
 * service token (support/billing-stub.ts). The billing side is covered by billing-service
 * `billing-lifecycle.int.test.ts`.
 */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '@nexuscore/contracts';

import { unlimitedSnapshot } from './support/billing-stub.js';
import { addMember, cleanupOrgs, createOrg, invitationTokenFor, systemRoleId, type TestOrg } from './support/rbac.js';
import { createVerifiedUser, startCoreApi, type TestCoreApi, uniqueEmail } from './support/test-app.js';

type Err = { error: { code: string; meta?: Record<string, unknown> } };

describe('entitlement enforcement in core-api (SECURITY §4 #8, BILLING §6.3)', () => {
  let api: TestCoreApi;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi();
  });
  afterAll(async () => {
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  /** New org whose billing snapshot (version 1) is `patch` applied to the unlimited snapshot. */
  async function orgWith(label: string, patch: (s: ReturnType<typeof unlimitedSnapshot>) => void): Promise<TestOrg> {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    const snapshot = unlimitedSnapshot(org.orgId, 1);
    patch(snapshot);
    api.billing.set(snapshot);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '1');
    return org;
  }

  const memberRole = () => systemRoleId(api, 'member');

  it('#8 concurrent invites cannot exceed limit.members (advisory lock): only the free seats succeed', async () => {
    const org = await orgWith(
      'seats',
      (s) => (s.features['limit.members'] = { type: 'limit', enabled: true, limit: 3 }),
    );
    const roleId = await memberRole();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        org.owner.client.post<Err>(`${org.base}/invitations`, { email: uniqueEmail(`seat${i}`), roleIds: [roleId] }),
      ),
    );
    const ok = results.filter((r) => r.status === 201);
    const refused = results.filter((r) => r.status === 403);
    expect(ok).toHaveLength(2); // owner (1) + 2 pending = 3
    expect(refused).toHaveLength(4);
    for (const r of refused)
      expect(r.body.error).toMatchObject({
        code: 'LIMIT_EXCEEDED',
        meta: { feature: 'limit.members', limit: 3, current: 3 },
      });
    expect(await api.prisma.invitation.count({ where: { organizationId: org.orgId, status: 'PENDING' } })).toBe(2);
  });

  it('#8 accept and reactivate are seat-checked server-side; a refused accept leaves the invitation pending', async () => {
    const org = await orgWith(
      'accept',
      (s) => (s.features['limit.members'] = { type: 'limit', enabled: true, limit: 2 }),
    );
    const member = await addMember(api, org, 'accept-m1'); // 2/2
    const invitee = await createVerifiedUser(api, 'accept-m2');
    // lower the limit after the invitation was created (e.g. downgrade) → acceptance refused
    const roleId = await memberRole();
    await api.prisma.membership.update({ where: { id: member.membershipId }, data: { status: 'SUSPENDED' } }); // 1 seat
    expect(
      (await org.owner.client.post(`${org.base}/invitations`, { email: invitee.email, roleIds: [roleId] })).status,
    ).toBe(201);
    await api.prisma.membership.update({ where: { id: member.membershipId }, data: { status: 'ACTIVE' } }); // 3 > 2 now
    const token = await invitationTokenFor(api, invitee.email);
    const accept = await invitee.client.post<Err>('/api/v1/invitations/accept', { token });
    expect(accept.status).toBe(403);
    expect(accept.body.error.code).toBe('LIMIT_EXCEEDED');
    expect(
      (await api.prisma.invitation.findFirstOrThrow({ where: { organizationId: org.orgId, email: invitee.email } }))
        .status,
    ).toBe('PENDING');
    // suspend then reactivate with no free seat → 403
    expect((await org.owner.client.post(`${org.base}/members/${member.membershipId}/suspend`, {})).status).toBe(200);
    await api.prisma.invitation.updateMany({ where: { organizationId: org.orgId }, data: { status: 'REVOKED' } });
    await api.prisma.membership.create({
      data: { organizationId: org.orgId, userId: invitee.userId, status: 'ACTIVE' },
    });
    const reactivate = await org.owner.client.post<Err>(`${org.base}/members/${member.membershipId}/reactivate`, {});
    expect(reactivate.status).toBe(403);
    expect(reactivate.body.error.code).toBe('LIMIT_EXCEEDED');
  });

  it('#8 feature route without the entitlement → 403 ENTITLEMENT_REQUIRED; reads stay open; no client-supplied plan data', async () => {
    const org = await orgWith(
      'flag',
      (s) => (s.features['flag.custom_roles'] = { type: 'boolean', enabled: false, limit: null }),
    );
    const create = await org.owner.client.post<Err>(`${org.base}/roles`, {
      name: 'Support',
      permissionKeys: ['members.read'],
    });
    expect(create.status).toBe(403);
    expect(create.body.error).toMatchObject({ code: 'ENTITLEMENT_REQUIRED', meta: { feature: 'flag.custom_roles' } });
    expect((await org.owner.client.get(`${org.base}/roles`)).status).toBe(200);
    // smuggled entitlement / plan fields are rejected, never interpreted
    const smuggled = await org.owner.client.post<Err>(`${org.base}/roles`, {
      key: 'support',
      name: 'Support',
      permissionKeys: ['members.read'],
      entitlements: { 'flag.custom_roles': true },
    });
    expect([400, 403]).toContain(smuggled.status); // refused either way; the field is never interpreted
    expect(await api.prisma.role.count({ where: { organizationId: org.orgId } })).toBe(0);
    // /context shows billing's snapshot, not anything the client could send
    const ctx = await org.owner.client.get<{
      data: { entitlements: { planKey: string; features: Record<string, { enabled: boolean }> } };
    }>(`${org.base}/context`);
    expect(ctx.body.data.entitlements.planKey).toBe('test-unlimited');
    expect(ctx.body.data.entitlements.features['flag.custom_roles']!.enabled).toBe(false);
    // the plan gains the feature (billing bumps ent:ver) → allowed on the next request
    const upgraded = unlimitedSnapshot(org.orgId, 2);
    api.billing.set(upgraded);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '2');
    expect(
      (
        await org.owner.client.post(`${org.base}/roles`, {
          key: 'support',
          name: 'Support',
          permissionKeys: ['members.read'],
        })
      ).status,
    ).toBe(201);
  });

  it('#8 suspended subscription (snapshot readOnly) → gated writes 403 SUBSCRIPTION_INACTIVE, reads 200', async () => {
    const org = await orgWith('suspended', (s) => (s.readOnly = true));
    const invite = await org.owner.client.post<Err>(`${org.base}/invitations`, {
      email: uniqueEmail('susp'),
      roleIds: [await memberRole()],
    });
    expect(invite.status).toBe(403);
    expect(invite.body.error.code).toBe('SUBSCRIPTION_INACTIVE');
    expect(
      (await org.owner.client.post<Err>(`${org.base}/roles`, { key: 'x1', name: 'X', permissionKeys: [] })).body.error
        .code,
    ).toBe('SUBSCRIPTION_INACTIVE');
    expect((await org.owner.client.get(`${org.base}/members`)).status).toBe(200);
  });

  it('billing down: reads keep working (last-known-good, degraded); limit-gated writes fail closed unless the current snapshot is cached', async () => {
    const org = await orgWith('down', () => undefined);
    const roleId = await memberRole();
    // warm the cache at version 1
    expect((await org.owner.client.get(`${org.base}/context`)).status).toBe(200);
    api.billing.down = true;
    try {
      // current-version snapshot cached → the write proceeds
      expect(
        (await org.owner.client.post(`${org.base}/invitations`, { email: uniqueEmail('d1'), roleIds: [roleId] }))
          .status,
      ).toBe(201);
      // billing publishes a newer version while unreachable → no current snapshot → 503 fail closed
      await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '5');
      const write = await org.owner.client.post<Err>(`${org.base}/invitations`, {
        email: uniqueEmail('d2'),
        roleIds: [roleId],
      });
      expect(write.status).toBe(503);
      expect(write.body.error).toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE',
        meta: { dependency: 'billing-service' },
      });
      // reads: members list and /context still served, entitlements from last-known-good flagged degraded
      expect((await org.owner.client.get(`${org.base}/members`)).status).toBe(200);
      const ctx = await org.owner.client.get<{
        data: { entitlementsDegraded: boolean; entitlements: { version: number } | null };
      }>(`${org.base}/context`);
      expect(ctx.status).toBe(200);
      expect(ctx.body.data.entitlementsDegraded).toBe(true);
      expect(ctx.body.data.entitlements?.version).toBe(1);
      // an org never seen by core → /context still 200 with entitlements null
      const fresh = await createOrg(api, `down-fresh-${randomUUID().slice(0, 4)}`);
      orgIds.push(fresh.orgId);
      const freshCtx = await fresh.owner.client.get<{ data: { entitlements: unknown; entitlementsDegraded: boolean } }>(
        `${fresh.base}/context`,
      );
      expect(freshCtx.status).toBe(200);
      expect(freshCtx.body.data).toMatchObject({ entitlements: null, entitlementsDegraded: true });
    } finally {
      api.billing.down = false;
    }
  });
});

/** Own app instance: the first describe leaves core's billing circuit breaker open (15 s), which would mask these. */
describe('billing-down last-known-good and cold-start behaviour (BILLING §6.3)', () => {
  let api: TestCoreApi;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi();
  });
  afterAll(async () => {
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  async function orgWith(label: string, patch: (s: ReturnType<typeof unlimitedSnapshot>) => void): Promise<TestOrg> {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    const snapshot = unlimitedSnapshot(org.orgId, 1);
    patch(snapshot);
    api.billing.set(snapshot);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '1');
    return org;
  }
  const memberRole = () => systemRoleId(api, 'member');

  it('billing down: last-known-good lives ≤ 24 h; a current-version LKG serves writes after the 10 min cache expires; an expired/absent LKG fails closed', async () => {
    const org = await orgWith('lkg', () => undefined);
    const roleId = await memberRole();
    // force a billing fetch (not a cache hit) so the LKG is written for this version
    await api.redis.del(REDIS_KEYS.entitlementsSnapshot(org.orgId, 1));
    expect((await org.owner.client.get(`${org.base}/context`)).status).toBe(200);
    const lkgKey = REDIS_KEYS.entitlementsLastKnownGood(org.orgId);
    const ttl = await api.redis.ttl(lkgKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(24 * 3600);
    api.billing.down = true;
    try {
      // the 10 min snapshot cache is gone, but the LKG is at the current version → gated write proceeds
      await api.redis.del(REDIS_KEYS.entitlementsSnapshot(org.orgId, 1));
      expect(
        (await org.owner.client.post(`${org.base}/invitations`, { email: uniqueEmail('lkg1'), roleIds: [roleId] }))
          .status,
      ).toBe(201);
      // a feature-gated route (flag.custom_roles) behaves the same once billing is ahead of the LKG
      await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '2');
      const role = await org.owner.client.post<Err>(`${org.base}/roles`, {
        key: 'lkg-role',
        name: 'Lkg',
        permissionKeys: ['members.read'],
      });
      expect(role.status).toBe(503);
      expect(role.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
      // the LKG expires (24 h) → reads degrade to null, writes still fail closed
      await api.redis.del(lkgKey);
      await api.redis.set(REDIS_KEYS.entitlementsVersion(org.orgId), '1');
      await api.redis.del(REDIS_KEYS.entitlementsSnapshot(org.orgId, 1));
      const ctx = await org.owner.client.get<{ data: { entitlements: unknown; entitlementsDegraded: boolean } }>(
        `${org.base}/context`,
      );
      expect(ctx.status).toBe(200);
      expect(ctx.body.data).toMatchObject({ entitlements: null, entitlementsDegraded: true });
      const write = await org.owner.client.post<Err>(`${org.base}/invitations`, {
        email: uniqueEmail('lkg2'),
        roleIds: [roleId],
      });
      expect(write.status).toBe(503);
      expect(write.body.error.code).toBe('DEPENDENCY_UNAVAILABLE');
      expect((await org.owner.client.get(`${org.base}/members`)).status).toBe(200);
      expect(await api.prisma.invitation.count({ where: { organizationId: org.orgId, status: 'PENDING' } })).toBe(1);
    } finally {
      api.billing.down = false;
    }
  });

  it('billing down: an org with no cached snapshot at all cannot use any entitlement-gated write (never fail open)', async () => {
    const org = await createOrg(api, `down-cold-${randomUUID().slice(0, 4)}`);
    orgIds.push(org.orgId);
    await api.redis.del(
      REDIS_KEYS.entitlementsLastKnownGood(org.orgId),
      REDIS_KEYS.entitlementsSnapshot(org.orgId, 0),
      REDIS_KEYS.entitlementsSnapshot(org.orgId, 1),
    );
    api.billing.down = true;
    try {
      const invite = await org.owner.client.post<Err>(`${org.base}/invitations`, {
        email: uniqueEmail('cold'),
        roleIds: [await memberRole()],
      });
      expect(invite.status).toBe(503);
      expect(invite.body.error).toMatchObject({
        code: 'DEPENDENCY_UNAVAILABLE',
        meta: { dependency: 'billing-service' },
      });
      const role = await org.owner.client.post<Err>(`${org.base}/roles`, {
        key: 'cold-role',
        name: 'Cold',
        permissionKeys: [],
      });
      expect(role.status).toBe(503);
      expect(await api.prisma.role.count({ where: { organizationId: org.orgId } })).toBe(0);
    } finally {
      api.billing.down = false;
    }
  });
});
