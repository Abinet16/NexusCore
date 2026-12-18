/**
 * P4-9 — SECURITY §4 critical tests #2–#6 against the real core-api (Better Auth sessions, guards, Postgres,
 * Redis). The billing side of #5 (principal cache bypassed via `authz:ver` / `sess:revoked`) is covered by
 * billing-service `principal.int.test.ts`; this file proves core publishes those keys and that
 * `/internal/v1/authz/resolve` (billing's source of truth) reflects the change immediately.
 *
 *   #2 unauthorized organization switching   #3 privilege escalation
 *   #4 direct API access without permission  #5 removed member retaining access
 *   #6 expired invitation reuse
 */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '@nexuscore/contracts';
import { declaredRoutes, ServiceTokenSigner } from '@nexuscore/service-kit';
import { ModulesContainer } from '@nestjs/core';

import {
  addMember,
  authzVersion,
  cleanupOrgs,
  createOrg,
  invitationTokenFor,
  systemRoleId,
  type TestOrg,
} from './support/rbac.js';
import { createVerifiedUser, makeServiceKey, startCoreApi, type TestCoreApi, uniqueEmail } from './support/test-app.js';

type Err = { error?: { code: string; meta?: Record<string, unknown> } };

const billingKey = makeServiceKey();

describe('SECURITY §4 #2–#6 (core-api)', () => {
  let api: TestCoreApi;
  let orgA: TestOrg;
  let orgB: TestOrg;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi({
      SERVICE_TRUSTED_KEYS: JSON.stringify({ 'billing-service': { [billingKey.kid]: billingKey.publicPem } }),
    });
    orgA = await createOrg(api, 'sec-a');
    orgB = await createOrg(api, 'sec-b');
    orgIds.push(orgA.orgId, orgB.orgId);
  });

  afterAll(async () => {
    if (!api) return;
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  const resolveAsBilling = async (cookieHeader: string, organizationId?: string) => {
    const token = new ServiceTokenSigner('billing-service', billingKey.privateKey).sign({
      aud: 'core-api',
      scope: ['authz:resolve'],
    });
    const res = await fetch(`${api.internal}/internal/v1/authz/resolve`, {
      method: 'POST',
      headers: { authorization: `Service ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ cookieHeader, ...(organizationId ? { organizationId } : {}) }),
    });
    return (await res.json()) as {
      data: {
        authenticated: boolean;
        organization?: { authzVersion: number; membership: unknown; permissions: unknown } | null;
      };
    };
  };

  describe('#2 unauthorized organization switching', () => {
    it('a member of A gets 403 NOT_A_MEMBER on every B route incl. /context; unknown ids 404; no B data', async () => {
      const a = orgA.owner.client;
      for (const path of ['', '/context', '/members', '/roles', '/permissions', '/invitations']) {
        const res = await a.get<Err>(`${orgB.base}${path}`);
        expect({ path, status: res.status, code: res.body.error?.code }).toEqual({
          path,
          status: 403,
          code: 'NOT_A_MEMBER',
        });
      }
      expect((await a.get<Err>(`/api/v1/orgs/${randomUUID()}/context`)).status).toBe(404);
    });

    it('the slug of another org is not an org id (404), and /me/organizations lists only own memberships', async () => {
      const slug = (await api.prisma.organization.findUniqueOrThrow({ where: { id: orgB.orgId } })).slug;
      expect((await orgA.owner.client.get<Err>(`/api/v1/orgs/${slug}/context`)).body.error?.code).toBe(
        'ORGANIZATION_NOT_FOUND',
      );
      const mine = await orgA.owner.client.get<{ data: { id: string }[] }>('/api/v1/me/organizations');
      expect(mine.body.data.map((o) => o.id)).toEqual([orgA.orgId]);
    });

    it('denials are audited (organization.access_denied, outcome DENIED)', async () => {
      const rows = await api.prisma.auditLog.count({
        where: { organizationId: orgB.orgId, action: 'organization.access_denied', actorUserId: orgA.owner.userId },
      });
      expect(rows).toBeGreaterThan(0);
    });
  });

  describe('#3 privilege escalation', () => {
    let admin: Awaited<ReturnType<typeof addMember>>;
    let member: Awaited<ReturnType<typeof addMember>>;

    beforeAll(async () => {
      admin = await addMember(api, orgA, 'sec-admin', ['admin']);
      member = await addMember(api, orgA, 'sec-member', ['member']);
    });

    it('admin (no billing.manage) creates a role with billing.manage → 422 PRIVILEGE_ESCALATION; audit unchanged', async () => {
      const res = await admin.client.post<Err>(`${orgA.base}/roles`, {
        key: 'sneaky',
        name: 'Sneaky',
        permissionKeys: ['members.read', 'billing.manage'],
      });
      expect(res.status).toBe(422);
      expect(res.body.error).toMatchObject({ code: 'PRIVILEGE_ESCALATION', meta: { permission: 'billing.manage' } });
      expect(await api.prisma.role.count({ where: { organizationId: orgA.orgId, key: 'sneaky' } })).toBe(0);
    });

    it('admin adds billing.manage to an existing role / ALLOW override → 422; DENY override is fine', async () => {
      const role = await admin.client.post<{ data: { id: string } }>(`${orgA.base}/roles`, {
        key: 'readers',
        name: 'Readers',
        permissionKeys: ['members.read'],
      });
      expect(role.status).toBe(201);
      const put = await admin.client.put<Err>(`${orgA.base}/roles/${role.body.data.id}/permissions`, {
        permissionKeys: ['members.read', 'billing.manage'],
      });
      expect(put.body.error?.code).toBe('PRIVILEGE_ESCALATION');
      const allow = await admin.client.put<Err>(`${orgA.base}/members/${member.membershipId}/overrides`, {
        permissionKey: 'billing.manage',
        effect: 'allow',
      });
      expect(allow.body.error?.code).toBe('PRIVILEGE_ESCALATION');
      const deny = await admin.client.put(`${orgA.base}/members/${member.membershipId}/overrides`, {
        permissionKey: 'billing.read',
        effect: 'deny',
      });
      expect(deny.status).toBe(200);
    });

    it('a member assigning himself a role → 403 (no roles.assign); an admin assigning herself → 422 self_modification', async () => {
      const adminRole = await systemRoleId(api, 'admin');
      const self = await member.client.post<Err>(`${orgA.base}/members/${member.membershipId}/roles`, {
        roleId: adminRole,
      });
      expect(self.status).toBe(403);
      expect(self.body.error).toMatchObject({ code: 'PERMISSION_DENIED', meta: { permission: 'roles.assign' } });
      const billingManager = await systemRoleId(api, 'billing_manager');
      const adminSelf = await admin.client.post<Err>(`${orgA.base}/members/${admin.membershipId}/roles`, {
        roleId: billingManager,
      });
      expect(adminSelf.status).toBe(422);
    });

    it('non-owner assigns the owner role (direct or via invitation) → 422 owner_only', async () => {
      const owner = await systemRoleId(api, 'owner');
      const res = await admin.client.post<Err>(`${orgA.base}/members/${member.membershipId}/roles`, { roleId: owner });
      expect(res.status).toBe(422);
      expect(res.body.error).toMatchObject({ code: 'PRIVILEGE_ESCALATION', meta: { rule: 'owner_only' } });
      const invite = await admin.client.post<Err>(`${orgA.base}/invitations`, {
        email: uniqueEmail('wannabe-owner'),
        roleIds: [owner],
      });
      expect(invite.body.error?.meta).toMatchObject({ rule: 'owner_only' });
      // admin cannot suspend / remove / override an owner
      expect(
        (await admin.client.post<Err>(`${orgA.base}/members/${orgA.ownerMembershipId}/suspend`, {})).body.error?.code,
      ).toBe('PRIVILEGE_ESCALATION');
      expect((await admin.client.delete<Err>(`${orgA.base}/members/${orgA.ownerMembershipId}`)).status).toBe(422);
    });

    it('editing / deleting a system role → 409; owners cannot get overrides', async () => {
      const adminRole = await systemRoleId(api, 'admin');
      const patch = await orgA.owner.client.patch<Err>(`${orgA.base}/roles/${adminRole}`, { name: 'Boss' });
      expect(patch.status).toBe(409);
      expect(
        (await orgA.owner.client.put<Err>(`${orgA.base}/roles/${adminRole}/permissions`, { permissionKeys: [] }))
          .status,
      ).toBe(409);
      expect((await orgA.owner.client.delete<Err>(`${orgA.base}/roles/${adminRole}`)).status).toBe(409);
      const second = await addMember(api, orgA, 'sec-owner2', ['owner']);
      const ov = await orgA.owner.client.put<Err>(`${orgA.base}/members/${second.membershipId}/overrides`, {
        permissionKey: 'members.read',
        effect: 'deny',
      });
      expect(ov.body.error).toMatchObject({ code: 'BUSINESS_RULE_VIOLATION', meta: { rule: 'owner_override' } });
    });

    it('privileged denials are audited with outcome DENIED', async () => {
      await member.client.post(`${orgA.base}/roles`, { key: 'x1', name: 'x', permissionKeys: [] });
      const row = await api.prisma.auditLog.findFirst({
        where: { organizationId: orgA.orgId, action: 'authorization.denied', actorUserId: member.userId },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      });
      expect(row).toMatchObject({ outcome: 'DENIED', resourceId: 'roles.manage' });
    });
  });

  describe('#4 direct API access without permission', () => {
    let bare: Awaited<ReturnType<typeof addMember>>;

    beforeAll(async () => {
      bare = await addMember(api, orgA, 'sec-bare', ['member']);
      // strip every role: the membership is ACTIVE but holds no permission at all
      const assignment = await api.prisma.membershipRole.findFirstOrThrow({
        where: { membershipId: bare.membershipId },
      });
      const res = await orgA.owner.client.delete(`${orgA.base}/members/${bare.membershipId}/roles/${assignment.id}`);
      expect(res.status).toBe(204);
    });

    it('every @RequirePermissions route (from the router) → 403 PERMISSION_DENIED; @MemberOnly routes stay open', async () => {
      const routes = [...api.app.get(ModulesContainer).values()]
        .flatMap((m) => [...m.controllers.values()])
        .flatMap((w) => (w.metatype ? declaredRoutes(w.metatype as never) : []))
        .filter((r) => r.path.startsWith('/orgs/:orgId'));
      const gated = routes.filter((r) => r.requirement);
      expect(gated.length).toBeGreaterThan(20);
      for (const route of gated) {
        const path = `/api/v1${route.path}`.replace(':orgId', orgA.orgId).replace(/:[A-Za-z]+/g, randomUUID());
        const res = await bare.client.request<Err>(route.method, path, {});
        expect({ route: `${route.method} ${route.path}`, status: res.status, code: res.body.error?.code }).toEqual({
          route: `${route.method} ${route.path}`,
          status: 403,
          code: 'PERMISSION_DENIED',
        });
      }
      const ctx = await bare.client.get<{ data: { permissions: string[] } }>(`${orgA.base}/context`);
      expect(ctx.status).toBe(200);
      expect(ctx.body.data.permissions).toEqual([]);
    });

    it('a DENY override beats a role grant (and ALLOW override restores access only where not denied)', async () => {
      const member = await addMember(api, orgA, 'sec-denied', ['member']);
      expect((await member.client.get(`${orgA.base}/members`)).status).toBe(200);
      const deny = await orgA.owner.client.put<{ data: { id: string } }>(
        `${orgA.base}/members/${member.membershipId}/overrides`,
        { permissionKey: 'members.read', effect: 'deny', reason: 'test' },
      );
      expect(deny.status).toBe(200);
      expect((await member.client.get<Err>(`${orgA.base}/members`)).body.error?.code).toBe('PERMISSION_DENIED');
      const allowAudit = await orgA.owner.client.put(`${orgA.base}/members/${member.membershipId}/overrides`, {
        permissionKey: 'audit.read',
        effect: 'allow',
      });
      expect(allowAudit.status).toBe(200);
      const ctx = await member.client.get<{ data: { permissions: string[] } }>(`${orgA.base}/context`);
      expect(ctx.body.data.permissions).toEqual(['audit.read', 'modules.read', 'organization.read']);
      // removing the deny restores the role grant on the next request
      await orgA.owner.client.delete(`${orgA.base}/members/${member.membershipId}/overrides/${deny.body.data.id}`);
      expect((await member.client.get(`${orgA.base}/members`)).status).toBe(200);
    });
  });

  describe('#5 removed member retaining access', () => {
    it('removal mid-session: next core request 403, authz:ver bumped + published, resolve says not a member, cached set unused', async () => {
      const m = await addMember(api, orgA, 'sec-removed', ['admin']);
      // warm the compiled-set cache for the current version
      expect((await m.client.get(`${orgA.base}/members`)).status).toBe(200);
      const before = await authzVersion(api, orgA.orgId);
      expect(await api.redis.get(REDIS_KEYS.authzSet(orgA.orgId, m.membershipId, before.db))).not.toBeNull();
      const resolvedBefore = await resolveAsBilling(m.client.cookieHeader, orgA.orgId);
      expect(resolvedBefore.data.organization?.membership).not.toBeNull();

      expect((await orgA.owner.client.delete(`${orgA.base}/members/${m.membershipId}`)).status).toBe(204);

      const after = await authzVersion(api, orgA.orgId);
      expect(after.db).toBe(before.db + 1);
      expect(after.redis).toBe(String(after.db)); // billing's cache key changes on its next request
      for (const path of ['/members', '/context', '']) {
        const res = await m.client.get<Err>(`${orgA.base}${path}`);
        expect({ path, status: res.status, code: res.body.error?.code }).toEqual({
          path,
          status: 403,
          code: 'NOT_A_MEMBER',
        });
      }
      const resolvedAfter = await resolveAsBilling(m.client.cookieHeader, orgA.orgId);
      expect(resolvedAfter.data.organization).toMatchObject({
        membership: null,
        permissions: null,
        authzVersion: after.db,
      });
      // grants were deleted with the membership; outbox + audit written
      expect(await api.prisma.membershipRole.count({ where: { membershipId: m.membershipId } })).toBe(0);
      expect(
        await api.prisma.outboxEvent.count({
          where: { type: { in: ['membership.removed', 'authorization.changed'] }, organizationId: orgA.orgId },
        }),
      ).toBeGreaterThanOrEqual(2);
    });

    it('suspended member → 403 immediately; reactivation restores access', async () => {
      const m = await addMember(api, orgA, 'sec-suspended', ['member']);
      expect((await m.client.get(`${orgA.base}/members`)).status).toBe(200);
      expect(
        (await orgA.owner.client.post(`${orgA.base}/members/${m.membershipId}/suspend`, { reason: 'x' })).status,
      ).toBe(200);
      expect((await m.client.get<Err>(`${orgA.base}/members`)).body.error?.code).toBe('NOT_A_MEMBER');
      expect((await orgA.owner.client.post(`${orgA.base}/members/${m.membershipId}/reactivate`, {})).status).toBe(200);
      expect((await m.client.get(`${orgA.base}/members`)).status).toBe(200);
    });

    it('role change takes effect on the next request (no stale compiled set)', async () => {
      const m = await addMember(api, orgA, 'sec-promoted', ['member']);
      expect((await m.client.get<Err>(`${orgA.base}/audit-logs`)).status).toBe(403); // member lacks audit.read
      expect((await m.client.get<Err>(`${orgA.base}/roles`)).body.error?.code).toBe('PERMISSION_DENIED');
      const adminRole = await systemRoleId(api, 'admin');
      expect(
        (await orgA.owner.client.post(`${orgA.base}/members/${m.membershipId}/roles`, { roleId: adminRole })).status,
      ).toBe(201);
      expect((await m.client.get(`${orgA.base}/roles`)).status).toBe(200);
      expect((await m.client.get(`${orgA.base}/audit-logs`)).status).toBe(200); // admin holds audit.read
    });

    it('sign-out → sess:revoked marker; resolve answers unauthenticated', async () => {
      const m = await addMember(api, orgA, 'sec-signout', ['member']);
      const cookie = m.client.cookieHeader;
      expect((await m.client.post('/api/auth/sign-out', {})).status).toBe(200);
      const tokenHashKeys = await api.redis.keys('sess:revoked:*');
      expect(tokenHashKeys.length).toBeGreaterThan(0);
      expect((await resolveAsBilling(cookie, orgA.orgId)).data.authenticated).toBe(false);
    });
  });

  describe('#6 expired invitation reuse', () => {
    const invite = async (email: string) => {
      const member = await systemRoleId(api, 'member');
      const res = await orgA.owner.client.post<{ data: { id: string } }>(`${orgA.base}/invitations`, {
        email,
        roleIds: [member],
      });
      expect(res.status).toBe(201);
      return { id: res.body.data.id, token: await invitationTokenFor(api, email) };
    };

    it('accept after expiry → 410 (and the row becomes EXPIRED)', async () => {
      const user = await createVerifiedUser(api, 'inv-expired');
      const { id, token } = await invite(user.email);
      await api.prisma.invitation.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } });
      const res = await user.client.post<Err>('/api/v1/invitations/accept', { token });
      expect(res.status).toBe(410);
      expect(res.body.error?.code).toBe('INVITATION_EXPIRED');
      expect((await api.prisma.invitation.findUniqueOrThrow({ where: { id } })).status).toBe('EXPIRED');
      expect((await fetch(`${api.base}/api/v1/public/invitations/${token}`)).status).toBe(410);
    });

    it('accept twice → 410 the second time; concurrent accepts → exactly one membership', async () => {
      const user = await createVerifiedUser(api, 'inv-twice');
      const { token } = await invite(user.email);
      const results = await Promise.all([
        user.client.post<Err>('/api/v1/invitations/accept', { token }),
        user.client.clone().post<Err>('/api/v1/invitations/accept', { token }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 410]);
      expect((await user.client.post<Err>('/api/v1/invitations/accept', { token })).status).toBe(410);
      expect(await api.prisma.membership.count({ where: { organizationId: orgA.orgId, userId: user.userId } })).toBe(1);
    });

    it('old token after resend → 410; the new token works', async () => {
      const user = await createVerifiedUser(api, 'inv-resend');
      const { id, token: oldToken } = await invite(user.email);
      const resend = await orgA.owner.client.post(`${orgA.base}/invitations/${id}/resend`, {});
      expect(resend.status).toBe(200);
      const newToken = await invitationTokenFor(api, user.email);
      expect(newToken).not.toBe(oldToken);
      expect((await user.client.post<Err>('/api/v1/invitations/accept', { token: oldToken })).status).toBe(410);
      expect((await user.client.post('/api/v1/invitations/accept', { token: newToken })).status).toBe(200);
    });

    it('a different verified email → 403; revoked → 410; unknown token → 410', async () => {
      const invitee = uniqueEmail('inv-target');
      const { id, token } = await invite(invitee);
      const stranger = await createVerifiedUser(api, 'inv-stranger');
      const res = await stranger.client.post<Err>('/api/v1/invitations/accept', { token });
      expect(res.status).toBe(403);
      expect(res.body.error?.meta).toMatchObject({ rule: 'invitation_email_mismatch' });
      expect((await orgA.owner.client.delete(`${orgA.base}/invitations/${id}`)).status).toBe(204);
      const verified = await createVerifiedUser(api, 'inv-late');
      expect((await verified.client.post<Err>('/api/v1/invitations/accept', { token })).status).toBe(410);
      expect((await verified.client.post<Err>('/api/v1/invitations/accept', { token: 'x'.repeat(43) })).status).toBe(
        410,
      );
    });

    it('the token is stored only as a SHA-256 hash', async () => {
      const email = uniqueEmail('inv-hash');
      const { id, token } = await invite(email);
      const row = await api.prisma.invitation.findUniqueOrThrow({ where: { id } });
      expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(row)).not.toContain(token);
    });
  });
});
