/**
 * Integration: Row-Level Security on the `billing` schema (P11-2, docs/MULTI-TENANCY.md §8), exercised with the
 * *runtime* role (nexus_billing) and hand-written SQL: fail closed without context, tenant isolation without a
 * WHERE, explicit bypass, transaction-local context. Requires a migrated Postgres (BILLING_DATABASE_URL).
 */
import { randomUUID } from 'node:crypto';

import { Prisma, PrismaClient, TENANT_MODELS } from '../index.js';

const url = process.env.BILLING_DATABASE_URL;
if (!url)
  throw new Error('BILLING_DATABASE_URL must be set for integration tests (see packages/db-billing/.env.example)');

type Tx = Prisma.TransactionClient;
const RLS_DENIED = /row-level security/i;

describe('billing schema row-level security', () => {
  const db = new PrismaClient({ datasourceUrl: url, log: [] });
  const tag = randomUUID().slice(0, 8);
  const orgA = randomUUID();
  const orgB = randomUUID();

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
  const count = (tx: Tx | PrismaClient) =>
    tx.$queryRaw<
      { n: bigint }[]
    >`SELECT count(*) AS n FROM billing_accounts WHERE organization_name LIKE ${`rls-${tag}%`}`.then((r) =>
      Number(r[0]!.n),
    );
  const insert = (tx: Tx | PrismaClient, org: string, name: string) =>
    tx.$executeRaw`INSERT INTO billing_accounts (id, organization_id, organization_name, updated_at)
      VALUES (gen_random_uuid(), ${org}::uuid, ${name}, now())`;

  beforeAll(async () => {
    await asSystem(async (tx) => {
      await insert(tx, orgA, `rls-${tag}-a`);
      await insert(tx, orgB, `rls-${tag}-b`);
    });
  });

  afterAll(async () => {
    await asSystem((tx) => tx.$executeRaw`DELETE FROM billing_accounts WHERE organization_name LIKE ${`rls-${tag}%`}`);
    await db.$disconnect();
  });

  it('runs as the non-owner runtime role (so RLS applies) and every tenant table is protected', async () => {
    const [who] = await db.$queryRaw<{ current_user: string; superuser: boolean; bypass: boolean }[]>`
      SELECT current_user, r.rolsuper AS superuser, r.rolbypassrls AS bypass FROM pg_roles r WHERE r.rolname = current_user`;
    expect(who).toMatchObject({ current_user: 'nexus_billing', superuser: false, bypass: false });

    const expected = Object.values(TENANT_MODELS).map(
      (m) => Prisma.dmmf.datamodel.models.find((x) => x.name === m.model)!.dbName ?? m.model,
    );
    expect(expected.length).toBeGreaterThanOrEqual(12);
    const rows = await db.$queryRaw<
      { table: string; enabled: boolean; forced: boolean; owner_is_me: boolean; policies: bigint }[]
    >`
      SELECT c.relname AS "table", c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
             (pg_get_userbyid(c.relowner) = current_user) AS owner_is_me,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'billing' AND c.relkind = 'r' AND c.relname = ANY(${expected})`;
    expect(rows.map((r) => r.table).sort()).toEqual([...expected].sort());
    for (const r of rows) {
      expect(r).toMatchObject({ enabled: true, forced: true, owner_is_me: false });
      expect(Number(r.policies)).toBeGreaterThanOrEqual(1);
    }
  });

  it('fails closed: no context -> no rows visible, writes rejected', async () => {
    expect(await count(db)).toBe(0);
    expect(await asSystem(count)).toBe(2);
    await expect(insert(db, randomUUID(), `rls-${tag}-x`)).rejects.toThrow(RLS_DENIED);
    await expect(
      db.$executeRaw`UPDATE billing_accounts SET organization_name = 'hacked' WHERE organization_name LIKE ${`rls-${tag}%`}`,
    ).resolves.toBe(0);
    await expect(
      db.$executeRaw`DELETE FROM billing_accounts WHERE organization_name LIKE ${`rls-${tag}%`}`,
    ).resolves.toBe(0);
    expect(await asSystem(count)).toBe(2);
  });

  it('org A context cannot read, update or delete org B rows even without a WHERE on organization_id', async () => {
    const seen = await asOrg(
      orgA,
      (tx) =>
        tx.$queryRaw<
          { organization_id: string }[]
        >`SELECT organization_id FROM billing_accounts WHERE organization_name LIKE ${`rls-${tag}%`}`,
    );
    expect(seen.map((r) => r.organization_id)).toEqual([orgA]);

    expect(
      await asOrg(
        orgA,
        (tx) =>
          tx.$executeRaw`UPDATE billing_accounts SET legal_name = 'A-only' WHERE organization_name LIKE ${`rls-${tag}%`}`,
      ),
    ).toBe(1);
    const rows = await asSystem(
      (tx) =>
        tx.$queryRaw<
          { organization_id: string; legal_name: string | null }[]
        >`SELECT organization_id, legal_name FROM billing_accounts WHERE organization_name LIKE ${`rls-${tag}%`}`,
    );
    expect(rows.find((r) => r.organization_id === orgB)?.legal_name).toBeNull();
    expect(rows.find((r) => r.organization_id === orgA)?.legal_name).toBe('A-only');

    await expect(asOrg(orgA, (tx) => insert(tx, orgB, `rls-${tag}-y`))).rejects.toThrow(RLS_DENIED);
    await expect(
      asOrg(
        orgA,
        (tx) =>
          tx.$executeRaw`UPDATE billing_accounts SET organization_id = ${orgB}::uuid WHERE organization_name LIKE ${`rls-${tag}%`}`,
      ),
    ).rejects.toThrow(RLS_DENIED);

    expect(
      await asOrg(
        orgA,
        (tx) => tx.$executeRaw`DELETE FROM billing_accounts WHERE organization_name LIKE ${`rls-${tag}%`}`,
      ),
    ).toBe(1);
    expect(await asSystem(count)).toBe(1);
    await asSystem((tx) => insert(tx, orgA, `rls-${tag}-a`));
  });

  it('system bypass sees and changes every tenant', async () => {
    expect(await asSystem(count)).toBe(2);
    expect(
      await asSystem(
        (tx) =>
          tx.$executeRaw`UPDATE billing_accounts SET legal_name = 'S' WHERE organization_name LIKE ${`rls-${tag}%`}`,
      ),
    ).toBe(2);
  });

  it('the context is transaction-local and never leaks to the next use of a pooled connection', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await asOrg(orgA, count)).toBe(1);
      expect(await count(db)).toBe(0);
      expect(await asSystem(count)).toBe(2);
      expect(await count(db)).toBe(0);
    }
  });
});
