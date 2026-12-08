/**
 * P4-4…P4-7 functional flows against the real core-api: members (list/filter/detail/suspend/reactivate/
 * remove/leave + last-owner rules), invitations (email through the worker consumer → Mailpit, preview,
 * accept, decline, revoke, re-join after removal, expiry job), custom roles (CRUD, reassign on delete),
 * scoped role assignments + scoped overrides (with a test module permission), effective-permissions
 * explain view, permission catalog, `/context`, audit rows and authz_version bumps.
 */
import { REDIS_KEYS } from '@nexuscore/contracts';

import { expirePendingInvitations } from '../domain/jobs/invitation-expiry.js';
import {
  addMember,
  authzVersion,
  cleanupOrgs,
  createOrg,
  invitationTokenFor,
  systemRoleId,
  type TestOrg,
} from './support/rbac.js';
import {
  createVerifiedUser,
  deliverPendingEmails,
  firstUrl,
  startCoreApi,
  type TestCoreApi,
  uniqueEmail,
  waitForEmail,
} from './support/test-app.js';

type Err = { error?: { code: string; meta?: Record<string, unknown> } };
type Page<T> = { data: T[]; meta: { pagination: { totalItems: number; page: number; pageSize: number } } };

const TEST_PERMISSION = 'p4test.projects.update';
const TEST_RESOURCE = 'p4test.project';

describe('membership & RBAC flows (P4-4…P4-7)', () => {
  let api: TestCoreApi;
  let org: TestOrg;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi();
    // a module-style permission scopable to a resource type (no module row: treated like a core permission)
    await api.prisma.permission.upsert({
      where: { key: TEST_PERMISSION },
      create: { key: TEST_PERMISSION, description: 'P4 test', scopableResourceTypes: [TEST_RESOURCE] },
      update: { scopableResourceTypes: [TEST_RESOURCE], isDeprecated: false },
    });
    org = await createOrg(api, 'flows');
    orgIds.push(org.orgId);
  });

  afterAll(async () => {
    if (!api) return;
    await cleanupOrgs(api, orgIds);
    await api.prisma.permission.deleteMany({ where: { key: TEST_PERMISSION } });
    await api.close();
  });

  it('/context returns org, membership roles and the owner’s full permission set', async () => {
    const res = await org.owner.client.get<{ data: Record<string, unknown> & { permissions: string[] } }>(
      `${org.base}/context`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      organization: { id: org.orgId, status: 'active' },
      membership: { id: org.ownerMembershipId, status: 'active', roles: [expect.objectContaining({ key: 'owner' })] },
      scopedPermissions: [],
      entitlements: expect.objectContaining({ planKey: 'test-unlimited', organizationId: org.orgId }),
      subscription: null,
      modules: [],
      navigation: [],
    });
    expect(res.body.data.permissions).toEqual(
      expect.arrayContaining(['billing.manage', 'organization.delete', TEST_PERMISSION]),
    );
  });

  it('permission catalog is grouped and includes scopable types', async () => {
    const res = await org.owner.client.get<{ data: { key: string; group: string; scopableResourceTypes: string[] }[] }>(
      `${org.base}/permissions`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.find((p) => p.key === 'members.read')).toMatchObject({ group: 'Members', moduleKey: null });
    expect(res.body.data.find((p) => p.key === TEST_PERMISSION)?.scopableResourceTypes).toEqual([TEST_RESOURCE]);
  });

  describe('invitations', () => {
    it('invite → email delivered (worker consumer → Mailpit) → preview → accept → member with the invited roles', async () => {
      const user = await createVerifiedUser(api, 'flow-invitee');
      const billingManager = await systemRoleId(api, 'billing_manager');
      const created = await org.owner.client.post<{ data: Record<string, unknown> }>(`${org.base}/invitations`, {
        email: user.email.toUpperCase(),
        roleIds: [billingManager],
        message: 'Welcome aboard',
      });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ email: user.email, status: 'pending', message: 'Welcome aboard' });
      expect(JSON.stringify(created.body)).not.toMatch(/token/i);

      expect(await deliverPendingEmails(api.prisma, user.email)).toBe(1);
      const mail = await waitForEmail(user.email, /invit/i);
      const url = firstUrl(mail.text);
      expect(url.startsWith(`${api.config.APP_URL}/invitations/`)).toBe(true);
      const token = url.split('/invitations/')[1]!;

      const preview = await fetch(`${api.base}/api/v1/public/invitations/${token}`);
      expect(preview.status).toBe(200);
      const body = (await preview.json()) as { data: { email: string; organization: { name: string } } };
      expect(body.data.organization.name).toBe('Org flows');
      expect(body.data.email).toMatch(/^i\*\*\*@example\.test$/);

      const accepted = await user.client.post<{ data: { membershipId: string; organization: { id: string } } }>(
        '/api/v1/invitations/accept',
        { token },
      );
      expect(accepted.status).toBe(200);
      expect(accepted.body.data.organization.id).toBe(org.orgId);
      const ctx = await user.client.get<{ data: { permissions: string[] } }>(`${org.base}/context`);
      expect(ctx.body.data.permissions).toEqual([
        'billing.manage',
        'billing.read',
        'members.read',
        'organization.read',
        'settings.read',
      ]);
      const audit = await api.prisma.auditLog.findMany({
        where: {
          organizationId: org.orgId,
          action: { in: ['invitation.created', 'invitation.accepted', 'membership.created'] },
        },
      });
      expect(new Set(audit.map((a) => a.action)).size).toBe(3);
    });

    it('roles beyond `member` need roles.assign; duplicate pending invite → 409; already a member → 409', async () => {
      const inviter = await addMember(api, org, 'flow-inviter', ['member']);
      // grant members.create only (via override) — can invite members but not admins
      const ov = await org.owner.client.put(`${org.base}/members/${inviter.membershipId}/overrides`, {
        permissionKey: 'members.create',
        effect: 'allow',
      });
      expect(ov.status).toBe(200);
      const member = await systemRoleId(api, 'member');
      const admin = await systemRoleId(api, 'admin');
      const email = uniqueEmail('flow-dup');
      expect((await inviter.client.post(`${org.base}/invitations`, { email, roleIds: [member] })).status).toBe(201);
      const asAdmin = await inviter.client.post<Err>(`${org.base}/invitations`, {
        email: uniqueEmail('x'),
        roleIds: [admin],
      });
      expect(asAdmin.body.error).toMatchObject({ code: 'PERMISSION_DENIED', meta: { permission: 'roles.assign' } });
      expect((await inviter.client.post<Err>(`${org.base}/invitations`, { email, roleIds: [member] })).status).toBe(
        409,
      );
      const existing = await org.owner.client.post<Err>(`${org.base}/invitations`, {
        email: inviter.email,
        roleIds: [member],
      });
      expect(existing.body.error).toMatchObject({ code: 'CONFLICT', meta: { rule: 'already_member' } });
      const unknownRole = await org.owner.client.post<Err>(`${org.base}/invitations`, {
        email: uniqueEmail('y'),
        roleIds: ['0193a8a4-0000-7000-8000-0000000000ff'],
      });
      expect(unknownRole.body.error).toMatchObject({ code: 'BUSINESS_RULE_VIOLATION', meta: { rule: 'unknown_role' } });
    });

    it('list [page] with status filter; decline → revoked; revoked cannot be resent', async () => {
      const user = await createVerifiedUser(api, 'flow-decliner');
      const member = await systemRoleId(api, 'member');
      const created = await org.owner.client.post<{ data: { id: string } }>(`${org.base}/invitations`, {
        email: user.email,
        roleIds: [member],
      });
      const list = await org.owner.client.get<Page<{ id: string; status: string }>>(
        `${org.base}/invitations?status=pending&pageSize=100`,
      );
      expect(list.body.data.some((i) => i.id === created.body.data.id)).toBe(true);
      expect(list.body.meta.pagination).toMatchObject({ page: 1, pageSize: 100 });
      expect((await org.owner.client.get<Err>(`${org.base}/invitations?bogus=1`)).status).toBe(400);

      const token = await invitationTokenFor(api, user.email);
      expect((await user.client.post('/api/v1/invitations/decline', { token })).status).toBe(204);
      const row = await api.prisma.invitation.findUniqueOrThrow({ where: { id: created.body.data.id } });
      expect(row).toMatchObject({ status: 'REVOKED', revokedById: user.userId });
      const resend = await org.owner.client.post<Err>(`${org.base}/invitations/${created.body.data.id}/resend`, {});
      expect(resend.body.error?.code).toBe('INVALID_STATE_TRANSITION');
    });

    it('expiry job: PENDING past expires_at → EXPIRED with a SYSTEM audit row; pending in the future untouched', async () => {
      const member = await systemRoleId(api, 'member');
      const past = await org.owner.client.post<{ data: { id: string } }>(`${org.base}/invitations`, {
        email: uniqueEmail('flow-old'),
        roleIds: [member],
      });
      const future = await org.owner.client.post<{ data: { id: string } }>(`${org.base}/invitations`, {
        email: uniqueEmail('flow-new'),
        roleIds: [member],
      });
      await api.prisma.invitation.update({
        where: { id: past.body.data.id },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      expect(await expirePendingInvitations(api.prisma)).toBeGreaterThanOrEqual(1);
      expect((await api.prisma.invitation.findUniqueOrThrow({ where: { id: past.body.data.id } })).status).toBe(
        'EXPIRED',
      );
      expect((await api.prisma.invitation.findUniqueOrThrow({ where: { id: future.body.data.id } })).status).toBe(
        'PENDING',
      );
      expect(
        await api.prisma.auditLog.count({
          where: { resourceId: past.body.data.id, action: 'invitation.expired', actorType: 'SYSTEM' },
        }),
      ).toBe(1);
      expect(await expirePendingInvitations(api.prisma, new Date())).toBe(0); // idempotent
    });

    it('a removed member can be re-invited and re-joins with the new roles only', async () => {
      const m = await addMember(api, org, 'flow-rejoin', ['admin']);
      expect((await org.owner.client.delete(`${org.base}/members/${m.membershipId}`)).status).toBe(204);
      const member = await systemRoleId(api, 'member');
      await org.owner.client.post(`${org.base}/invitations`, { email: m.email, roleIds: [member] });
      const token = await invitationTokenFor(api, m.email);
      const res = await m.client.post<{ data: { membershipId: string } }>('/api/v1/invitations/accept', { token });
      expect(res.status).toBe(200);
      expect(res.body.data.membershipId).toBe(m.membershipId);
      const ctx = await m.client.get<{ data: { membership: { roles: { key: string }[] } } }>(`${org.base}/context`);
      expect(ctx.body.data.membership.roles.map((r) => r.key)).toEqual(['member']);
    });
  });

  describe('members', () => {
    it('list [page] with q / status / roleId / sort and detail with overrides', async () => {
      const m = await addMember(api, org, 'flow-listed', ['member']);
      const list = await org.owner.client.get<Page<{ id: string; user: { email: string }; roles: unknown[] }>>(
        `${org.base}/members?q=flow-listed&sort=-joinedAt`,
      );
      expect(list.status).toBe(200);
      expect(list.body.data.map((x) => x.id)).toEqual([m.membershipId]);
      expect(list.body.meta.pagination.totalItems).toBe(1);
      const owners = await org.owner.client.get<Page<{ id: string }>>(
        `${org.base}/members?roleId=${await systemRoleId(api, 'owner')}`,
      );
      expect(owners.body.data.map((x) => x.id)).toContain(org.ownerMembershipId);
      expect((await org.owner.client.get<Err>(`${org.base}/members?pageSize=1000`)).status).toBe(400);
      const detail = await org.owner.client.get<{ data: { overrides: unknown[]; roles: { role: { key: string } }[] } }>(
        `${org.base}/members/${m.membershipId}`,
      );
      expect(detail.body.data.roles[0]!.role.key).toBe('member');
      expect(detail.body.data.overrides).toEqual([]);
      expect((await org.owner.client.get(`${org.base}/members/not-a-uuid`)).status).toBe(404);
    });

    it('suspend → audit + authz bump; double suspend 409; self-suspend 422; reactivate', async () => {
      const m = await addMember(api, org, 'flow-susp', ['member']);
      const v0 = await authzVersion(api, org.orgId);
      const res = await org.owner.client.post<{ data: { status: string } }>(
        `${org.base}/members/${m.membershipId}/suspend`,
        {},
      );
      expect(res.body.data.status).toBe('suspended');
      const v1 = await authzVersion(api, org.orgId);
      expect(v1.db).toBe(v0.db + 1);
      expect(v1.redis).toBe(String(v1.db));
      expect((await org.owner.client.post<Err>(`${org.base}/members/${m.membershipId}/suspend`, {})).status).toBe(409);
      expect(
        (await org.owner.client.post<Err>(`${org.base}/members/${org.ownerMembershipId}/suspend`, {})).body.error?.meta,
      ).toMatchObject({
        rule: 'self_modification',
      });
      expect((await org.owner.client.post(`${org.base}/members/${m.membershipId}/reactivate`, {})).status).toBe(200);
      const audit = await api.prisma.auditLog.findFirstOrThrow({
        where: { resourceId: m.membershipId, action: 'membership.suspended' },
      });
      expect(audit.metadata).toMatchObject({ before: { status: 'ACTIVE' }, after: { status: 'SUSPENDED' } });
    });

    it('last owner cannot leave, be demoted or removed; with a second owner it works', async () => {
      const solo = await createOrg(api, 'flow-solo');
      orgIds.push(solo.orgId);
      const leave = await solo.owner.client.post<Err>(`${solo.base}/leave`, {});
      expect(leave.body.error).toMatchObject({ code: 'BUSINESS_RULE_VIOLATION', meta: { rule: 'last_owner' } });
      const co = await addMember(api, solo, 'flow-coowner', ['owner']);
      // co-owner removes the original owner's owner role → allowed (one owner remains)
      const assignment = await api.prisma.membershipRole.findFirstOrThrow({
        where: { membershipId: solo.ownerMembershipId },
      });
      expect(
        (await co.client.delete(`${solo.base}/members/${solo.ownerMembershipId}/roles/${assignment.id}`)).status,
      ).toBe(204);
      // now co is the last owner: the demoted original cannot do owner things, co cannot leave
      expect((await co.client.post<Err>(`${solo.base}/leave`, {})).status).toBe(422);
      expect((await solo.owner.client.get<Err>(`${solo.base}/members`)).body.error?.code).toBe('PERMISSION_DENIED');
      // the original (now role-less) member can leave
      expect((await solo.owner.client.post(`${solo.base}/leave`, {})).status).toBe(204);
      expect((await solo.owner.client.get<Err>(`${solo.base}/context`)).body.error?.code).toBe('NOT_A_MEMBER');
    });
  });

  describe('roles & overrides', () => {
    it('custom role CRUD + memberCount + delete with reassignment', async () => {
      const created = await org.owner.client.post<{
        data: { id: string; permissionKeys: string[]; memberCount: number };
      }>(`${org.base}/roles`, {
        key: 'auditors',
        name: 'Auditors',
        permissionKeys: ['audit.read', 'members.read', 'audit.read'],
      });
      expect(created.status).toBe(201);
      expect(created.body.data).toMatchObject({ permissionKeys: ['audit.read', 'members.read'], memberCount: 0 });
      const roleId = created.body.data.id;
      expect(
        (await org.owner.client.post<Err>(`${org.base}/roles`, { key: 'auditors', name: 'x', permissionKeys: [] }))
          .status,
      ).toBe(409);
      expect(
        (await org.owner.client.post<Err>(`${org.base}/roles`, { key: 'owner', name: 'x', permissionKeys: [] })).status,
      ).toBe(400);
      expect(
        (
          await org.owner.client.post<Err>(`${org.base}/roles`, {
            key: 'bad',
            name: 'x',
            permissionKeys: ['nope.read'],
          })
        ).body.error?.meta,
      ).toMatchObject({ rule: 'unknown_permission' });

      const m = await addMember(api, org, 'flow-auditor', ['member']);
      expect((await org.owner.client.post(`${org.base}/members/${m.membershipId}/roles`, { roleId })).status).toBe(201);
      expect((await org.owner.client.post<Err>(`${org.base}/members/${m.membershipId}/roles`, { roleId })).status).toBe(
        409,
      );
      const got = await org.owner.client.get<{ data: { memberCount: number } }>(`${org.base}/roles/${roleId}`);
      expect(got.body.data.memberCount).toBe(1);
      expect((await m.client.get(`${org.base}/roles`)).status).toBe(403);

      const patched = await org.owner.client.patch<{ data: { name: string } }>(`${org.base}/roles/${roleId}`, {
        name: 'Auditors (EU)',
      });
      expect(patched.body.data.name).toBe('Auditors (EU)');
      const put = await org.owner.client.put<{ data: { permissionKeys: string[] } }>(
        `${org.base}/roles/${roleId}/permissions`,
        {
          permissionKeys: ['audit.read', 'roles.read'],
        },
      );
      expect(put.body.data.permissionKeys).toEqual(['audit.read', 'roles.read']);
      expect((await m.client.get(`${org.base}/roles`)).status).toBe(200); // effective on the next request

      const list = await org.owner.client.get<Page<{ key: string; isSystem: boolean }>>(
        `${org.base}/roles?type=custom`,
      );
      expect(list.body.data.map((r) => r.key)).toContain('auditors');
      expect(list.body.data.every((r) => !r.isSystem)).toBe(true);

      const billingManager = await systemRoleId(api, 'billing_manager');
      expect(
        (await org.owner.client.delete(`${org.base}/roles/${roleId}?reassignToRoleId=${billingManager}`)).status,
      ).toBe(204);
      const roles = await org.owner.client.get<{ data: { role: { key: string } }[] }>(
        `${org.base}/members/${m.membershipId}/roles`,
      );
      expect(roles.body.data.map((r) => r.role.key).sort()).toEqual(['billing_manager', 'member']);
      expect(await api.prisma.auditLog.count({ where: { resourceId: roleId, action: { startsWith: 'role.' } } })).toBe(
        4,
      );
    });

    it('scoped role assignment and scoped deny override on a resource-scopable permission', async () => {
      const role = await org.owner.client.post<{ data: { id: string } }>(`${org.base}/roles`, {
        key: 'project-editor',
        name: 'Project editor',
        permissionKeys: [TEST_PERMISSION],
      });
      const m = await addMember(api, org, 'flow-scoped', ['member']);
      const badScope = await org.owner.client.post<Err>(`${org.base}/members/${m.membershipId}/roles`, {
        roleId: await systemRoleId(api, 'admin'),
        scope: { type: TEST_RESOURCE, id: 'p1' },
      });
      expect(badScope.body.error?.meta).toMatchObject({ rule: 'invalid_scope' });
      const assigned = await org.owner.client.post<{ data: { scope: { type: string; id: string } } }>(
        `${org.base}/members/${m.membershipId}/roles`,
        { roleId: role.body.data.id, scope: { type: TEST_RESOURCE, id: 'p1' } },
      );
      expect(assigned.status).toBe(201);
      expect(assigned.body.data.scope).toEqual({ type: TEST_RESOURCE, id: 'p1' });
      const deny = await org.owner.client.put(`${org.base}/members/${m.membershipId}/overrides`, {
        permissionKey: TEST_PERMISSION,
        effect: 'deny',
        scope: { type: TEST_RESOURCE, id: 'p2' },
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      expect(deny.status).toBe(200);
      const ctx = await m.client.get<{ data: { permissions: string[]; scopedPermissions: unknown[] } }>(
        `${org.base}/context`,
      );
      expect(ctx.body.data.permissions).not.toContain(TEST_PERMISSION);
      expect(ctx.body.data.scopedPermissions).toEqual([
        { permission: TEST_PERMISSION, scope: { type: TEST_RESOURCE, id: 'p1' } },
      ]);

      const explain = await org.owner.client.get<{
        data: { scopedGrants: unknown[]; scopedDenies: unknown[]; sources: { kind: string; effect: string }[] };
      }>(`${org.base}/members/${m.membershipId}/effective-permissions`);
      expect(explain.status).toBe(200);
      expect(explain.body.data.scopedDenies).toEqual([
        { permission: TEST_PERMISSION, scope: { type: TEST_RESOURCE, id: 'p2' } },
      ]);
      expect(explain.body.data.sources).toEqual(
        expect.arrayContaining([expect.objectContaining({ kind: 'override', effect: 'deny' })]),
      );
      // compiled set cached with TTL ≤ the override expiry
      const v = await authzVersion(api, org.orgId);
      const ttl = await api.redis.ttl(REDIS_KEYS.authzSet(org.orgId, m.membershipId, v.db));
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(600);
      const past = await org.owner.client.put<Err>(`${org.base}/members/${m.membershipId}/overrides`, {
        permissionKey: 'audit.read',
        effect: 'allow',
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      });
      expect(past.status).toBe(400);
    });

    it('expired ALLOW overrides stop granting without any write (resolver filters by expiry)', async () => {
      const m = await addMember(api, org, 'flow-expiring', ['member']);
      await org.owner.client.put(`${org.base}/members/${m.membershipId}/overrides`, {
        permissionKey: 'audit.read',
        effect: 'allow',
        expiresAt: new Date(Date.now() + 2000).toISOString(),
      });
      const ctx1 = await m.client.get<{ data: { permissions: string[] } }>(`${org.base}/context`);
      expect(ctx1.body.data.permissions).toContain('audit.read');
      await new Promise((r) => setTimeout(r, 2500));
      const ctx2 = await m.client.get<{ data: { permissions: string[] } }>(`${org.base}/context`);
      expect(ctx2.body.data.permissions).not.toContain('audit.read');
    });
  });
});
