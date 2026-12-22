/**
 * Seeds the data the load scenarios use, ONLY through public APIs (+ the Prisma client for what no API exposes:
 * marking e-mails verified, reading invitation tokens from the outbox, the seeded admin's e-mail). RLS is never
 * touched. Every org is isolated: owner + N members (sessions kept), Business plan through the real checkout with a
 * signed fake-provider webhook (so each org has a paid invoice), Project Management installed, projects + tasks,
 * custom roles. The platform admin is enrolled with TOTP (restored by `pnpm load:cleanup`).
 *
 *   pnpm load:seed [--orgs 5] [--members 10] [--projects 20] [--tasks 5]
 * Output: load/.data/fixture.json (git-ignored; contains session cookies and the admin TOTP secret).
 */
import { createHmac, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';

import {
  BILLING_URL,
  Client,
  coreEnv,
  corePrisma,
  FAKE_WEBHOOK_SECRET,
  FIXTURE_FILE,
  PASSWORD,
  readFixture,
  restoreAdmin,
  secretFromUri,
  sleep,
  totp,
  uniq,
} from './lib/common.mjs';

const { values: args } = parseArgs({
  options: {
    orgs: { type: 'string', default: '5' },
    members: { type: 'string', default: '10' },
    projects: { type: 'string', default: '20' },
    tasks: { type: 'string', default: '5' },
  },
});
const N = { orgs: +args.orgs, members: +args.members, projects: +args.projects, tasks: +args.tasks };
const prisma = corePrisma();
const run = uniq();

async function pool(items, limit, fn) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx], idx);
      }
    }),
  );
  return out;
}

async function newUser(label) {
  const email = `load-${run}-${label}@example.test`;
  const client = new Client();
  await client.ok('POST', '/api/auth/sign-up/email', { email, password: PASSWORD, name: `Load ${label}` });
  const user = await prisma.user.update({ where: { email }, data: { emailVerified: true }, select: { id: true } });
  await prisma.outboxEvent.deleteMany({
    where: { type: 'notification.email_requested', payload: { path: ['payload', 'to'], equals: email } },
  });
  await client.ok('POST', '/api/auth/sign-in/email', { email, password: PASSWORD });
  return { client, email, userId: user.id };
}

async function waitFor(what, fn, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(500);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function seedOrg(index) {
  const owner = await newUser(`o${index}-owner`);
  const org = await owner.client.ok('POST', '/api/v1/orgs', { name: `Load Org ${run}-${index}` });
  const orgId = org.id;
  const core = `/api/v1/orgs/${orgId}`;
  const billing = (p) => owner.client.ok('GET', `${core}/billing${p}`, undefined, { base: BILLING_URL });

  // Business plan through the real checkout; the (fake) provider's signed webhook settles the invoice.
  await waitFor('free subscription', async () => {
    const r = await owner.client.get(`${core}/billing/subscription`, { base: BILLING_URL });
    return r.status === 200 && r.body?.data?.status === 'active';
  });
  const plans = await billing('/plans');
  const business = plans.find((p) => p.key === 'business');
  const price = business.prices.find((p) => p.currency === 'USD' && p.amountMinor > 0);
  const change = await owner.client.ok(
    'POST',
    `${core}/billing/subscription/change-plan`,
    { planPriceId: price.id, provider: 'stripe' },
    { base: BILLING_URL, headers: { 'idempotency-key': randomUUID() } },
  );
  const providerReference = new URL(change.checkoutUrl ?? change.checkout.checkoutUrl).pathname.split('/').pop();
  const body = JSON.stringify({ id: `load-${randomUUID()}`, type: 'payment.succeeded', providerReference });
  const hook = await fetch(`${BILLING_URL}/api/v1/webhooks/stripe`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-fake-signature': createHmac('sha256', FAKE_WEBHOOK_SECRET).update(body).digest('hex'),
    },
    body,
  });
  if (hook.status !== 200) throw new Error(`webhook -> ${hook.status} ${await hook.text()}`);
  await waitFor('business plan active', async () => (await billing('/subscription')).plan.key === 'business');

  // Project Management installed + active.
  await owner.client.ok('POST', `${core}/modules/project-management/install`, {});
  await waitFor('project-management active', async () => {
    const r = await owner.client.get(`${core}/modules/project-management`);
    return r.body?.data?.status === 'active';
  });

  // Roles: two custom roles; members get `member`, every third also a custom role.
  const roles = await owner.client.ok('GET', `${core}/roles?pageSize=100`);
  const memberRole = roles.find((r) => r.key === 'member' && r.isSystem);
  const custom = [];
  for (const [key, permissionKeys] of [
    ['load-viewer', ['members.read', 'roles.read']],
    ['load-pm-lead', ['project-management.projects.read', 'project-management.projects.create']],
  ]) {
    custom.push(await owner.client.ok('POST', `${core}/roles`, { key: `${key}-${run}`, name: key, permissionKeys }));
  }

  // Members: invite → token from the outbox (what the worker would mail) → accept.
  const members = await pool(
    Array.from({ length: N.members }, (_, i) => i),
    4,
    async (m) => {
      const u = await newUser(`o${index}-m${m}`);
      const roleIds = [memberRole.id, ...(m % 3 === 0 ? [custom[0].id] : [])];
      await owner.client.ok('POST', `${core}/invitations`, { email: u.email, roleIds });
      const evt = await prisma.outboxEvent.findFirstOrThrow({
        where: { type: 'notification.email_requested', payload: { path: ['payload', 'to'], equals: u.email } },
        orderBy: { createdAt: 'desc' },
      });
      const token = evt.payload.payload.data.url.split('/invitations/')[1];
      await prisma.outboxEvent.deleteMany({ where: { id: evt.id } });
      const accepted = await u.client.ok('POST', '/api/v1/invitations/accept', { token });
      return { email: u.email, userId: u.userId, membershipId: accepted.membershipId, cookie: u.client.cookie };
    },
  );

  // Projects + tasks.
  const pm = `${core}/m/project-management`;
  const projectIds = [];
  for (let p = 0; p < N.projects; p++) {
    const project = await owner.client.ok('POST', `${pm}/projects`, { name: `Project ${p}`, description: 'load' });
    projectIds.push(project.id);
    for (let t = 0; t < N.tasks; t++)
      await owner.client.ok('POST', `${pm}/projects/${project.id}/tasks`, { title: `Task ${p}.${t}` });
  }
  const membership = (await owner.client.ok('GET', `${core}/context`)).membership;
  console.log(`org ${index}: ${orgId} seeded (${N.members} members, ${N.projects} projects)`);
  return {
    orgId,
    owner: {
      email: owner.email,
      userId: owner.userId,
      membershipId: membership?.id ?? null,
      cookie: owner.client.cookie,
    },
    members,
    projectIds,
    roleIds: { member: memberRole.id, viewer: custom[0].id },
  };
}

async function enrollAdmin() {
  const env = coreEnv();
  const email = env.SEED_PLATFORM_ADMIN_EMAIL?.toLowerCase();
  const password = env.SEED_PLATFORM_ADMIN_PASSWORD;
  if (!email || !password) throw new Error('SEED_PLATFORM_ADMIN_EMAIL/PASSWORD missing (apps/core-api/.env.local)');
  const client = new Client();
  const res = await client.post('/api/auth/sign-in/email', { email, password });
  if (res.status !== 200) throw new Error(`admin sign-in failed: ${res.status}`);
  if (res.body?.twoFactorRedirect)
    throw new Error('The seeded admin already has 2FA (previous run?). Run `pnpm load:cleanup` or disable it first.');
  const enable = await client.ok('POST', '/api/auth/two-factor/enable', { password });
  const secret = secretFromUri(enable.totpURI);
  await client.ok('POST', '/api/auth/two-factor/verify-totp', { code: totp(secret) });
  return { email, password, secret, cookie: client.cookie };
}

const started = Date.now();
mkdirSync(dirname(FIXTURE_FILE), { recursive: true });
await restoreAdmin(readFixture()); // a previous run (or crash) may have left the admin enrolled
const admin = await enrollAdmin();
// Persist the admin secret immediately: `pnpm load:cleanup` needs it even if seeding fails half-way.
writeFileSync(FIXTURE_FILE, JSON.stringify({ admin, orgs: [] }, null, 2));
const orgs = await pool(
  Array.from({ length: N.orgs }, (_, i) => i),
  2,
  seedOrg,
);
writeFileSync(FIXTURE_FILE, JSON.stringify({ createdAt: new Date().toISOString(), counts: N, admin, orgs }, null, 2));
await prisma.$disconnect();
console.log(`seeded ${orgs.length} orgs in ${((Date.now() - started) / 1000).toFixed(1)} s -> ${FIXTURE_FILE}`);
