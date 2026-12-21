/**
 * Integration: Row-Level Security on the `core` schema (P11-2, docs/MULTI-TENANCY.md §8), exercised with the
 * *runtime* role (nexus_core) and hand-written SQL — no tenant-scoped client in between — so the policies
 * themselves are what is proven: fail closed without context, tenant isolation without a WHERE, explicit bypass.
 * Requires a migrated Postgres (CORE_DATABASE_URL → nexus_core).
 */
import { randomUUID } from 'node:crypto';

import { Prisma, PrismaClient, TENANT_MODELS } from '../index.js';

const url = process.env.CORE_DATABASE_URL;
if (!url) throw new Error('CORE_DATABASE_URL must be set for integration tests (see packages/db-core/.env.example)');

type Tx = Prisma.TransactionClient;
const RLS_DENIED = /row-level security/i;

describe('core schema row-level security', () => {
  const db = new PrismaClient({ datasourceUrl: url, log: [] });
  const tag = randomUUID().slice(0, 8);
  const key = `test.rls_${tag}`;
  let orgA = '';
  let orgB = '';

  const asOrg = <T>(org: string, fn: (tx: Tx) => Promise<T>): Promise<T> =>
    db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${org}, true)`;
      return fn(tx);
    });
  const asSystem = <T>(fn: (tx: Tx) => Promise<T>): Promise<T> =>
    db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      return fn(tx);
    });
  const countSettings = (tx: Tx | PrismaClient) =>
    tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM organization_settings WHERE key = ${key}`.then((r) =>
      Number(r[0]!.n),
    );

  beforeAll(async () => {
    // organizations is a global table (no RLS)
    const orgs = await Promise.all(
      ['a', 'b'].map((x) =>
        db.organization.create({ data: { name: `Rls ${x} ${tag}`, slug: `rls-${x}-${tag}` }, select: { id: true } }),
      ),
    );
    [orgA, orgB] = orgs.map((o) => o.id) as [string, string];
    await asSystem(
      (tx) =>
        tx.$executeRaw`INSERT INTO organization_settings (id, organization_id, key, value, updated_at)
        VALUES (gen_random_uuid(), ${orgA}::uuid, ${key}, '"A"'::jsonb, now()),
               (gen_random_uuid(), ${orgB}::uuid, ${key}, '"B"'::jsonb, now())`,
    );
  });

  afterAll(async () => {
    await asSystem((tx) => tx.$executeRaw`DELETE FROM organization_settings WHERE key = ${key}`);
    await db.organization.deleteMany({ where: { id: { in: [orgA, orgB] } } });
    await db.$disconnect();
  });

  it('runs as the non-owner runtime role (so RLS applies) and every tenant table is protected', async () => {
    const [who] = await db.$queryRaw<{ current_user: string; superuser: boolean; bypass: boolean }[]>`
      SELECT current_user, r.rolsuper AS superuser, r.rolbypassrls AS bypass FROM pg_roles r WHERE r.rolname = current_user`;
    expect(who).toMatchObject({ current_user: 'nexus_core', superuser: false, bypass: false });

    const expected = Object.values(TENANT_MODELS).map(
      (m) => Prisma.dmmf.datamodel.models.find((x) => x.name === m.model)!.dbName ?? m.model,
    );
    expect(expected.length).toBeGreaterThanOrEqual(11);
    const rows = await db.$queryRaw<
      { table: string; enabled: boolean; forced: boolean; owner_is_me: boolean; policies: bigint }[]
    >`
      SELECT c.relname AS "table", c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
             (pg_get_userbyid(c.relowner) = current_user) AS owner_is_me,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'core' AND c.relkind = 'r' AND c.relname = ANY(${expected})`;
    expect(rows.map((r) => r.table).sort()).toEqual([...expected].sort());
    for (const r of rows) {
      expect(r).toMatchObject({ enabled: true, forced: true, owner_is_me: false });
      expect(Number(r.policies)).toBeGreaterThanOrEqual(1);
    }
  });

  it('fails closed: no context -> no rows visible, writes rejected', async () => {
    expect(await countSettings(db)).toBe(0); // rows exist (see the system read below) but are invisible
    expect(await asSystem(countSettings)).toBe(2);
    await expect(
      db.$executeRaw`INSERT INTO organization_settings (id, organization_id, key, value, updated_at)
        VALUES (gen_random_uuid(), ${orgA}::uuid, ${key + '.x'}, '1'::jsonb, now())`,
    ).rejects.toThrow(RLS_DENIED);
    await expect(
      db.$executeRaw`UPDATE organization_settings SET value = '"hacked"'::jsonb WHERE key = ${key}`,
    ).resolves.toBe(0);
    await expect(db.$executeRaw`DELETE FROM organization_settings WHERE key = ${key}`).resolves.toBe(0);
    expect(await asSystem(countSettings)).toBe(2);
  });

  it('an empty or unrelated context also sees nothing', async () => {
    expect(await asOrg('', countSettings)).toBe(0);
    expect(await asOrg(randomUUID(), countSettings)).toBe(0);
  });

  it('org A context cannot read, update or delete org B rows even without a WHERE on organization_id', async () => {
    const seen = await asOrg(
      orgA,
      (tx) =>
        tx.$queryRaw<
          { organization_id: string }[]
        >`SELECT organization_id FROM organization_settings WHERE key = ${key}`,
    );
    expect(seen.map((r) => r.organization_id)).toEqual([orgA]);
    expect(
      await asOrg(orgA, (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM organization_settings`).then(
        (r) => Number(r[0]!.n),
      ),
    ).toBeGreaterThanOrEqual(1);

    const updated = await asOrg(
      orgA,
      (tx) => tx.$executeRaw`UPDATE organization_settings SET value = '"A2"'::jsonb WHERE key = ${key}`,
    );
    expect(updated).toBe(1);
    const values = await asSystem(
      (tx) =>
        tx.$queryRaw<
          { organization_id: string; value: string }[]
        >`SELECT organization_id, value::text AS value FROM organization_settings WHERE key = ${key}`,
    );
    expect(values.find((r) => r.organization_id === orgB)?.value).toBe('"B"');
    expect(values.find((r) => r.organization_id === orgA)?.value).toBe('"A2"');

    // inserting for another tenant, or moving a row to another tenant, violates WITH CHECK
    await expect(
      asOrg(
        orgA,
        (tx) => tx.$executeRaw`INSERT INTO organization_settings (id, organization_id, key, value, updated_at)
        VALUES (gen_random_uuid(), ${orgB}::uuid, ${key + '.y'}, '1'::jsonb, now())`,
      ),
    ).rejects.toThrow(RLS_DENIED);
    await expect(
      asOrg(
        orgA,
        (tx) => tx.$executeRaw`UPDATE organization_settings SET organization_id = ${orgB}::uuid WHERE key = ${key}`,
      ),
    ).rejects.toThrow(RLS_DENIED);

    expect(await asOrg(orgA, (tx) => tx.$executeRaw`DELETE FROM organization_settings WHERE key = ${key}`)).toBe(1);
    expect(await asSystem(countSettings)).toBe(1); // B's row survived
    await asSystem(
      (tx) => tx.$executeRaw`INSERT INTO organization_settings (id, organization_id, key, value, updated_at)
      VALUES (gen_random_uuid(), ${orgA}::uuid, ${key}, '"A"'::jsonb, now())`,
    );
  });

  it('system bypass sees and changes every tenant', async () => {
    expect(await asSystem(countSettings)).toBe(2);
    expect(
      await asSystem((tx) => tx.$executeRaw`UPDATE organization_settings SET value = '"S"'::jsonb WHERE key = ${key}`),
    ).toBe(2);
  });

  it('the context is transaction-local: it never leaks to the next use of a pooled connection', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await asOrg(orgA, countSettings)).toBe(1);
      expect(await countSettings(db)).toBe(0);
      expect(await asSystem(countSettings)).toBe(2);
      expect(await countSettings(db)).toBe(0);
    }
  });

  it('a tenant context does not inherit an earlier bypass in the same session', async () => {
    const n = await db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.bypass_rls', 'on', true)`;
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${orgA}, true), set_config('app.bypass_rls', '', true)`;
      return countSettings(tx);
    });
    expect(n).toBe(1);
  });
});
