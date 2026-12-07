/**
 * Integration: Postgres role/schema isolation for the `billing` schema (docs/DATABASE.md §9.3, §12; ADR-0013).
 * Requires a migrated Postgres (docker compose + `pnpm db:migrate:core` / `db:migrate:billing`).
 *   BILLING_DATABASE_URL           → nexus_billing (runtime)
 *   BILLING_MIGRATOR_DATABASE_URL  → nexus_migrator_billing (optional assertions)
 *   TEST_CORE_DATABASE_URL         → nexus_core (the other service's runtime role)
 */
import { PrismaClient } from '../index.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests (see packages/db-billing/.env.example)`);
  return value;
}

const PERMISSION_DENIED = /permission denied/i;

describe('billing schema isolation', () => {
  const billingRuntime = new PrismaClient({ datasourceUrl: requireEnv('BILLING_DATABASE_URL') });
  const coreRuntime = new PrismaClient({ datasourceUrl: requireEnv('TEST_CORE_DATABASE_URL') });
  const migratorUrl = process.env.BILLING_MIGRATOR_DATABASE_URL;
  const billingMigrator = migratorUrl ? new PrismaClient({ datasourceUrl: migratorUrl }) : null;

  afterAll(async () => {
    await Promise.all([billingRuntime.$disconnect(), coreRuntime.$disconnect(), billingMigrator?.$disconnect()]);
  });

  it('nexus_billing connects as the expected role and can read billing tables', async () => {
    const [who] = await billingRuntime.$queryRaw<{ current_user: string }[]>`SELECT current_user`;
    expect(who?.current_user).toBe('nexus_billing');
    await expect(billingRuntime.plan.count()).resolves.toBeGreaterThanOrEqual(0);
    await expect(billingRuntime.$queryRawUnsafe('SELECT count(*) FROM billing.features')).resolves.toBeDefined();
  });

  it('nexus_billing cannot read core.* (schema-qualified)', async () => {
    await expect(billingRuntime.$queryRawUnsafe('SELECT 1 FROM core.users LIMIT 1')).rejects.toThrow(PERMISSION_DENIED);
    await expect(billingRuntime.$queryRawUnsafe('SELECT 1 FROM core.organizations LIMIT 1')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  it('nexus_billing cannot run DDL in its own schema (migrations are the migrator role only)', async () => {
    await expect(billingRuntime.$executeRawUnsafe('CREATE TABLE billing.isolation_probe (id int)')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  it('nexus_core (the other service) cannot read billing.*', async () => {
    const [who] = await coreRuntime.$queryRaw<{ current_user: string }[]>`SELECT current_user`;
    expect(who?.current_user).toBe('nexus_core');
    await expect(coreRuntime.$queryRawUnsafe('SELECT 1 FROM billing.plans LIMIT 1')).rejects.toThrow(PERMISSION_DENIED);
    await expect(coreRuntime.$queryRawUnsafe('SELECT 1 FROM billing.subscriptions LIMIT 1')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  (billingMigrator ? it : it.skip)('nexus_migrator_billing cannot read or alter core.*', async () => {
    await expect(billingMigrator!.$queryRawUnsafe('SELECT 1 FROM core.users LIMIT 1')).rejects.toThrow(
      PERMISSION_DENIED,
    );
    await expect(billingMigrator!.$executeRawUnsafe('CREATE TABLE core.isolation_probe (id int)')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  it('raw-SQL CHECK constraints are active (DATABASE §9.2): lowercase currency is rejected', async () => {
    await expect(
      billingRuntime.$transaction(async (tx) => {
        const plan = await tx.plan.create({ data: { key: `isolation-probe-${Date.now()}`, name: 'probe' } });
        await tx.planPrice.create({ data: { planId: plan.id, currency: 'usd', amountMinor: 100n, interval: 'MONTH' } });
      }),
    ).rejects.toThrow(/plan_prices_currency_ck|check constraint/i);
    await expect(billingRuntime.plan.count({ where: { key: { startsWith: 'isolation-probe-' } } })).resolves.toBe(0);
  });
});
