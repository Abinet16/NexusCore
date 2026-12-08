/** Helpers for the Phase 4 membership / RBAC integration tests (real HTTP flows against the test app). */
import { REDIS_KEYS } from '@nexuscore/contracts';

import { createVerifiedUser, type HttpClient, type TestCoreApi, uniqueEmail } from './test-app.js';

export interface TestUser {
  client: HttpClient;
  email: string;
  userId: string;
}

export interface TestOrg {
  orgId: string;
  owner: TestUser;
  ownerMembershipId: string;
  base: string;
}

export async function systemRoleId(api: TestCoreApi, key: string): Promise<string> {
  return (await api.prisma.role.findFirstOrThrow({ where: { key, organizationId: null }, select: { id: true } })).id;
}

export async function createOrg(api: TestCoreApi, label: string): Promise<TestOrg> {
  const owner = await createVerifiedUser(api, `${label}-owner`);
  const res = await owner.client.post<{ data: { id: string } }>('/api/v1/orgs', { name: `Org ${label}` });
  if (res.status !== 201) throw new Error(`create org failed: ${res.status} ${JSON.stringify(res.body)}`);
  const orgId = res.body.data.id;
  const membership = await api.prisma.membership.findFirstOrThrow({ where: { organizationId: orgId } });
  return { orgId, owner, ownerMembershipId: membership.id, base: `/api/v1/orgs/${orgId}` };
}

/** Raw invitation token of the newest invitation email event to `email` (as the worker would send it). */
export async function invitationTokenFor(api: TestCoreApi, email: string): Promise<string> {
  const row = await api.prisma.outboxEvent.findFirstOrThrow({
    where: {
      type: 'notification.email_requested',
      payload: { path: ['payload', 'to'], equals: email.toLowerCase() },
    },
    orderBy: { createdAt: 'desc' },
  });
  const url = (row.payload as { payload: { data: { url: string } } }).payload.data.url;
  const token = url.split('/invitations/')[1];
  if (!token) throw new Error(`no token in ${url}`);
  return token;
}

/** Invites a new verified user with the given system roles and accepts through the API. */
export async function addMember(
  api: TestCoreApi,
  org: TestOrg,
  label: string,
  roleKeys: string[] = ['member'],
): Promise<TestUser & { membershipId: string }> {
  const user = await createVerifiedUser(api, label);
  const roleIds = await Promise.all(roleKeys.map((k) => systemRoleId(api, k)));
  const invite = await org.owner.client.post(`${org.base}/invitations`, { email: user.email, roleIds });
  if (invite.status !== 201) throw new Error(`invite failed: ${invite.status} ${JSON.stringify(invite.body)}`);
  const token = await invitationTokenFor(api, user.email);
  const accepted = await user.client.post<{ data: { membershipId: string } }>('/api/v1/invitations/accept', { token });
  if (accepted.status !== 200) throw new Error(`accept failed: ${accepted.status} ${JSON.stringify(accepted.body)}`);
  return { ...user, membershipId: accepted.body.data.membershipId };
}

export async function authzVersion(api: TestCoreApi, orgId: string): Promise<{ db: number; redis: string | null }> {
  const org = await api.prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { authzVersion: true } });
  return { db: org.authzVersion, redis: await api.redis.get(REDIS_KEYS.authzVersion(orgId)) };
}

export async function cleanupOrgs(api: TestCoreApi, orgIds: string[]): Promise<void> {
  await api.prisma.outboxEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
}

export { uniqueEmail };
