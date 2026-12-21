/**
 * P11-2 — Postgres RLS through the services' data layer (MULTI-TENANCY §8): the tenant-scoped client sets the
 * organization context, the system client sets the bypass, and a plain runtime-role client sees nothing.
 * (The policies themselves are proven with hand-written SQL in packages/db-core/src/__tests__/rls.int.test.ts.)
 */
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@nexuscore/db-core';

import { createCoreSystemClient, createTenantClient } from '../database/tenant-client.js';
import { expirePendingInvitations } from '../domain/jobs/invitation-expiry.js';

describe('row-level security via the data layer (integration, core schema)', () => {
  const plain = new PrismaClient({ datasourceUrl: process.env.CORE_DATABASE_URL, log: [] });
  const system = createCoreSystemClient(plain);
  const tag = randomUUID().slice(0, 8);
  const key = `test.rls_${tag}`;
  let orgA = '';
  let orgB = '';
  let user = '';

  beforeAll(async () => {
    const orgs = await Promise.all(
      ['a', 'b'].map((x) => plain.organization.create({ data: { name: `Rls ${x} ${tag}`, slug: `rls-${x}-${tag}` } })),
    );
    [orgA, orgB] = orgs.map((o) => o.id) as [string, string];
    user = (await plain.user.create({ data: { name: 'Rls', email: `rls-${tag}@example.test` } })).id;
    await system.organizationSetting.createMany({
      data: [
        { organizationId: orgA, key, value: 'A' },
        { organizationId: orgB, key, value: 'B' },
      ],
    });
    const past = new Date(Date.now() - 60_000);
    await system.invitation.createMany({
      data: [orgA, orgB].map((organizationId, i) => ({
        organizationId,
        email: `inv${i}-${tag}@example.test`,
        tokenHash: `rls-${tag}-${i}`,
        expiresAt: past,
        invitedById: user,
      })),
    });
  });

  afterAll(async () => {
    // organizations stay: the expiry job wrote (append-only, FK-referencing) audit rows for them
    await system.invitation.deleteMany({ where: { organizationId: { in: [orgA, orgB] } } });
    await system.organizationSetting.deleteMany({ where: { key } });
    await plain.user.deleteMany({ where: { id: user } });
    await plain.$disconnect();
  });

  it('a plain runtime client (no context) sees no tenant rows and cannot write them', async () => {
    expect(await plain.organizationSetting.count({ where: { key } })).toBe(0);
    expect(await plain.organizationSetting.findMany()).toEqual([]);
    await expect(
      plain.organizationSetting.create({ data: { organizationId: orgA, key: `${key}.x`, value: 'x' } }),
    ).rejects.toThrow(/row-level security/i);
    expect(await plain.$queryRaw`SELECT 1 FROM organization_settings LIMIT 1`).toEqual([]);
  });

  it('the tenant client runs under its organization context, also for raw SQL without any WHERE', async () => {
    const a = createTenantClient(plain, orgA);
    const raw = await a.$queryRaw<
      { organization_id: string }[]
    >`SELECT organization_id FROM organization_settings WHERE key = ${key}`;
    expect(raw.map((r) => r.organization_id)).toEqual([orgA]);
    const all = await a.$queryRaw<
      { organization_id: string }[]
    >`SELECT DISTINCT organization_id FROM organization_settings`;
    expect(all.every((r) => r.organization_id === orgA)).toBe(true);
    // global model with a relation select into a tenant table (the tenant-context guard's query shape)
    const org = await a.organization.findUnique({
      where: { id: orgA },
      select: { settings: { where: { key }, select: { value: true } } },
    });
    expect(org?.settings).toHaveLength(1);
    const other = await a.organization.findUnique({
      where: { id: orgB },
      select: { settings: { where: { key }, select: { value: true } } },
    });
    expect(other?.settings).toEqual([]);
  });

  it('the system client crosses tenants (bypass) at root level and inside transactions', async () => {
    expect(await system.organizationSetting.count({ where: { key } })).toBe(2);
    expect(
      await system.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM organization_settings WHERE key = ${key}`,
    ).toEqual([{ n: 2n }]);
    const inTx = await system.$transaction(async (tx) => tx.organizationSetting.count({ where: { key } }));
    expect(inTx).toBe(2);
  });

  it('contexts never bleed within one transaction: tenant -> system -> tenant', async () => {
    const result = await plain.$transaction(async (tx) => {
      const scoped = createTenantClient(tx, orgA);
      const sys = createCoreSystemClient(tx);
      const first = await scoped.organizationSetting.count({ where: { key } });
      const crossing = await sys.organizationSetting.count({ where: { key } });
      const last = await scoped.organizationSetting.count({ where: { key } });
      const concurrent = await Promise.all([
        scoped.organizationSetting.count({ where: { key } }),
        sys.organizationSetting.count({ where: { key } }),
      ]);
      return { first, crossing, last, concurrent };
    });
    expect(result).toEqual({ first: 1, crossing: 2, last: 1, concurrent: [1, 2] });
  });

  it('a system job (invitation expiry scan) works across tenants under RLS', async () => {
    const expired = await expirePendingInvitations(system);
    expect(expired).toBeGreaterThanOrEqual(2);
    const rows = await system.invitation.findMany({ where: { tokenHash: { startsWith: `rls-${tag}` } } });
    expect(rows.map((r) => r.status)).toEqual(['EXPIRED', 'EXPIRED']);
  });
});
