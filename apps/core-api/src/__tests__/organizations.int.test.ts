/**
 * P3-3 / P3-5 integration: organization creation is one transaction (org + owner membership + owner role
 * + audit + outbox `organization.created`), slug rules, get/update with permissions, /me/organizations,
 * TenantContextGuard (membership re-checked per request, denial audited), AuditService atomicity.
 */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '@nexuscore/contracts';

import { TransactionHost } from '../database/transaction-host.js';
import { AuditService } from '../modules/audit-logs/application/audit.service.js';
import { IdentityService } from '../modules/auth/application/identity.service.js';
import { createVerifiedUser, startCoreApi, type TestCoreApi } from './support/test-app.js';

interface OrgBody {
  data: { id: string; name: string; slug: string; status: string; logoUrl: string | null };
}
interface ErrorBody {
  error: { code: string; meta?: Record<string, unknown>; details?: { field?: string }[] };
}

describe('organizations (integration)', () => {
  let api: TestCoreApi;
  const orgIds: string[] = [];

  beforeAll(async () => {
    api = await startCoreApi();
  });

  afterAll(async () => {
    if (!api) return;
    // organizations/audit rows stay (audit_logs is append-only and restricts org deletion);
    // outbox rows of this run are removed so a dev worker does not provision billing for test orgs.
    await api.prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    await api.close();
  });

  it('requires a verified email to create an organization', async () => {
    // Better Auth only issues sessions after verification; un-verify a signed-in user to reach the guard.
    const user = await createVerifiedUser(api, 'unverified');
    await api.prisma.user.update({ where: { id: user.userId }, data: { emailVerified: false } });
    await api.app.get(IdentityService).refreshCachedUser(user.userId, 'Test unverified');

    const res = await user.client.post<ErrorBody>('/api/v1/orgs', { name: 'Nope Inc' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('creates org + owner membership + owner role + audit + outbox in one transaction', async () => {
    const owner = await createVerifiedUser(api, 'owner');
    const name = `Acme ${randomUUID().slice(0, 6)}`;
    const res = await owner.client.post<OrgBody>('/api/v1/orgs', { name });
    expect(res.status).toBe(201);
    const org = res.body.data;
    orgIds.push(org.id);
    expect(org).toMatchObject({ name, status: 'active', logoUrl: null });
    expect(org.slug).toBe(name.toLowerCase().replace(/ /g, '-'));

    const membership = await api.prisma.membership.findUniqueOrThrow({
      where: { organizationId_userId: { organizationId: org.id, userId: owner.userId } },
      include: { roles: { include: { role: true } } },
    });
    expect(membership.status).toBe('ACTIVE');
    expect(membership.roles).toHaveLength(1);
    expect(membership.roles[0]).toMatchObject({ scopeType: 'organization', scopeId: org.id });
    expect(membership.roles[0]!.role).toMatchObject({ key: 'owner', isSystem: true, organizationId: null });

    const audit = await api.prisma.auditLog.findMany({
      where: { organizationId: org.id, action: 'organization.created' },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      actorType: 'USER',
      actorUserId: owner.userId,
      actorMembershipId: membership.id,
      outcome: 'SUCCESS',
      resourceType: 'organization',
      resourceId: org.id,
    });
    expect(audit[0]!.requestId).toBeTruthy();

    const outbox = await api.prisma.outboxEvent.findMany({
      where: { organizationId: org.id, type: 'organization.created' },
    });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.status).toBe('PENDING');
    expect((outbox[0]!.payload as { payload: unknown }).payload).toEqual({
      organizationId: org.id,
      name,
      slug: org.slug,
      ownerUserId: owner.userId,
      ownerEmail: owner.email,
    });
    expect(await api.redis.get(REDIS_KEYS.authzVersion(org.id))).toBe('0');

    // GET /me/organizations lists it with the owner role
    const mine = await owner.client.get<{ data: { id: string; membershipId: string; roles: { key: string }[] }[] }>(
      '/api/v1/me/organizations',
    );
    expect(mine.status).toBe(200);
    expect(mine.body.data).toEqual([
      expect.objectContaining({
        id: org.id,
        membershipId: membership.id,
        roles: [expect.objectContaining({ key: 'owner' })],
      }),
    ]);
  });

  it('enforces slug rules: explicit duplicates conflict, derived duplicates get a suffix, reserved/invalid rejected', async () => {
    const { client } = await createVerifiedUser(api, 'slugs');
    const slug = `team-${randomUUID().slice(0, 8)}`;
    const first = await client.post<OrgBody>('/api/v1/orgs', { name: 'Team', slug });
    expect(first.status).toBe(201);
    orgIds.push(first.body.data.id);

    const duplicate = await client.post<ErrorBody>('/api/v1/orgs', { name: 'Team 2', slug });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe('CONFLICT');

    const derived = await client.post<OrgBody>('/api/v1/orgs', { name: slug });
    expect(derived.status).toBe(201);
    orgIds.push(derived.body.data.id);
    expect(derived.body.data.slug).toMatch(new RegExp(`^${slug}-[a-z0-9]{6}$`));

    for (const bad of ['admin', 'ab', 'Has-Caps', 'double--dash', '-lead', 'x'.repeat(49)]) {
      const res = await client.post<ErrorBody>('/api/v1/orgs', { name: 'Bad', slug: bad });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    }
    // organizationId (or any unknown key) can not be smuggled in the body
    const smuggled = await client.post<ErrorBody>('/api/v1/orgs', { name: 'Smuggle', organizationId: randomUUID() });
    expect(smuggled.status).toBe(400);
  });

  it('get/update follow permissions; members are re-checked on every request; denials are audited', async () => {
    const owner = await createVerifiedUser(api, 'perm-owner');
    const created = await owner.client.post<OrgBody>('/api/v1/orgs', { name: 'Perm Co' });
    const orgId = created.body.data.id;
    orgIds.push(orgId);

    // add a plain member (system role `member`: organization.read, no organization.update)
    const member = await createVerifiedUser(api, 'perm-member');
    const memberRole = await api.prisma.role.findFirstOrThrow({ where: { organizationId: null, key: 'member' } });
    const membership = await api.prisma.membership.create({
      data: { organizationId: orgId, userId: member.userId, status: 'ACTIVE' },
    });
    await api.prisma.membershipRole.create({
      data: {
        organizationId: orgId,
        membershipId: membership.id,
        roleId: memberRole.id,
        scopeType: 'organization',
        scopeId: orgId,
      },
    });

    expect((await member.client.get(`/api/v1/orgs/${orgId}`)).status).toBe(200);
    const denied = await member.client.patch<ErrorBody>(`/api/v1/orgs/${orgId}`, { name: 'Hacked' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatchObject({ code: 'PERMISSION_DENIED', meta: { permission: 'organization.update' } });

    const updated = await owner.client.patch<OrgBody>(`/api/v1/orgs/${orgId}`, {
      name: 'Perm Company',
      logoUrl: 'https://cdn.example.com/logo.png',
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({ name: 'Perm Company', logoUrl: 'https://cdn.example.com/logo.png' });
    const audit = await api.prisma.auditLog.findFirstOrThrow({
      where: { organizationId: orgId, action: 'organization.updated' },
    });
    expect(audit.metadata).toMatchObject({ before: { name: 'Perm Co' }, after: { name: 'Perm Company' } });
    expect(await api.prisma.outboxEvent.count({ where: { organizationId: orgId, type: 'organization.updated' } })).toBe(
      1,
    );

    // suspend the member → the very next request is rejected and audited
    await api.prisma.membership.update({ where: { id: membership.id }, data: { status: 'SUSPENDED' } });
    const gone = await member.client.get<ErrorBody>(`/api/v1/orgs/${orgId}`);
    expect(gone.status).toBe(403);
    expect(gone.body.error.code).toBe('NOT_A_MEMBER');
    const denial = await api.prisma.auditLog.findFirst({
      where: { organizationId: orgId, action: 'organization.access_denied', actorUserId: member.userId },
    });
    expect(denial?.outcome).toBe('DENIED');
    const mine = await member.client.get<{ data: unknown[] }>('/api/v1/me/organizations');
    expect(mine.body.data).toEqual([]);

    // suspended organization → 403 ORGANIZATION_SUSPENDED for its members
    await api.prisma.organization.update({ where: { id: orgId }, data: { status: 'SUSPENDED' } });
    const suspended = await owner.client.get<ErrorBody>(`/api/v1/orgs/${orgId}`);
    expect(suspended.body.error.code).toBe('ORGANIZATION_SUSPENDED');
    await api.prisma.organization.update({ where: { id: orgId }, data: { status: 'DELETED' } });
    const deleted = await owner.client.get<ErrorBody>(`/api/v1/orgs/${orgId}`);
    expect(deleted.status).toBe(404);
    expect(deleted.body.error.code).toBe('ORGANIZATION_NOT_FOUND');
  });

  it('AuditService.record() is part of the business transaction and the table is append-only', async () => {
    const transactions = api.app.get(TransactionHost);
    const audit = api.app.get(AuditService);
    const action = `test.rollback_${randomUUID().slice(0, 8)}`;
    await expect(
      transactions.run(async (tx) => {
        await audit.record(tx, {
          organizationId: null,
          actor: { type: 'SYSTEM' },
          action,
          metadata: { password: 'x' },
        });
        throw new Error('business failure');
      }),
    ).rejects.toThrow('business failure');
    expect(await api.prisma.auditLog.count({ where: { action } })).toBe(0);

    const { id } = await transactions.run((tx) =>
      audit.record(tx, { organizationId: null, actor: { type: 'SYSTEM' }, action, metadata: { apiKey: 'k', ok: 1 } }),
    );
    const row = await api.prisma.auditLog.findUniqueOrThrow({ where: { id } });
    expect(row.metadata).toEqual({ apiKey: '[redacted]', ok: 1 });
    await expect(api.prisma.auditLog.update({ where: { id }, data: { action: 'tampered' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(api.prisma.auditLog.delete({ where: { id } })).rejects.toThrow(/append-only/);
  });
});
