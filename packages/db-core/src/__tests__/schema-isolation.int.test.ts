/**
 * Integration: Postgres role/schema isolation for the `core` schema (docs/DATABASE.md §9.3, §12; ADR-0013).
 * Requires a migrated Postgres (docker compose + `pnpm db:migrate:core` / `db:migrate:billing`).
 *   CORE_DATABASE_URL           → nexus_core (runtime)
 *   CORE_MIGRATOR_DATABASE_URL  → nexus_migrator_core (optional assertions)
 *   TEST_BILLING_DATABASE_URL   → nexus_billing (the other service's runtime role)
 */
import { PrismaClient } from '../index.js';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} must be set for integration tests (see packages/db-core/.env.example)`);
  return value;
}

const PERMISSION_DENIED = /permission denied/i;

describe('core schema isolation', () => {
  const coreRuntime = new PrismaClient({ datasourceUrl: requireEnv('CORE_DATABASE_URL') });
  const billingRuntime = new PrismaClient({ datasourceUrl: requireEnv('TEST_BILLING_DATABASE_URL') });
  const migratorUrl = process.env.CORE_MIGRATOR_DATABASE_URL;
  const coreMigrator = migratorUrl ? new PrismaClient({ datasourceUrl: migratorUrl }) : null;

  afterAll(async () => {
    await Promise.all([coreRuntime.$disconnect(), billingRuntime.$disconnect(), coreMigrator?.$disconnect()]);
  });

  it('nexus_core connects as the expected role and can read core tables', async () => {
    const [who] = await coreRuntime.$queryRaw<{ current_user: string }[]>`SELECT current_user`;
    expect(who?.current_user).toBe('nexus_core');
    await expect(coreRuntime.permission.count()).resolves.toBeGreaterThanOrEqual(0);
    await expect(coreRuntime.$queryRawUnsafe('SELECT count(*) FROM core.roles')).resolves.toBeDefined();
  });

  it('nexus_core cannot read billing.* (schema-qualified)', async () => {
    await expect(coreRuntime.$queryRawUnsafe('SELECT 1 FROM billing.plans LIMIT 1')).rejects.toThrow(PERMISSION_DENIED);
    await expect(coreRuntime.$queryRawUnsafe('SELECT 1 FROM billing.billing_accounts LIMIT 1')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  it('nexus_core cannot run DDL in its own schema (migrations are the migrator role only)', async () => {
    await expect(coreRuntime.$executeRawUnsafe('CREATE TABLE core.isolation_probe (id int)')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  it('nexus_billing (the other service) cannot read core.*', async () => {
    const [who] = await billingRuntime.$queryRaw<{ current_user: string }[]>`SELECT current_user`;
    expect(who?.current_user).toBe('nexus_billing');
    await expect(billingRuntime.$queryRawUnsafe('SELECT 1 FROM core.users LIMIT 1')).rejects.toThrow(PERMISSION_DENIED);
    await expect(billingRuntime.$queryRawUnsafe('SELECT 1 FROM core.permissions LIMIT 1')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  (coreMigrator ? it : it.skip)('nexus_migrator_core cannot read or alter billing.*', async () => {
    await expect(coreMigrator!.$queryRawUnsafe('SELECT 1 FROM billing.plans LIMIT 1')).rejects.toThrow(
      PERMISSION_DENIED,
    );
    await expect(coreMigrator!.$executeRawUnsafe('CREATE TABLE billing.isolation_probe (id int)')).rejects.toThrow(
      PERMISSION_DENIED,
    );
  });

  it('audit_logs is append-only (DATABASE §9.1 trigger), even for the runtime role', async () => {
    await expect(
      coreRuntime.$transaction(async (tx) => {
        const row = await tx.auditLog.create({ data: { actorType: 'SYSTEM', action: 'test.append_only_probe' } });
        await tx.auditLog.update({ where: { id: row.id }, data: { action: 'test.tampered' } });
      }),
    ).rejects.toThrow(/append-only/);
    await expect(coreRuntime.auditLog.count({ where: { action: 'test.append_only_probe' } })).resolves.toBe(0);
  });

  it('system role keys are unique (roles_system_key_uq partial index)', async () => {
    const insert = `INSERT INTO core.roles (id, key, name, is_system, updated_at)
      VALUES (gen_random_uuid(), 'isolation_probe_role', 'probe', true, now())`;
    await expect(
      coreRuntime.$transaction(async (tx) => {
        await tx.$executeRawUnsafe(insert);
        await tx.$executeRawUnsafe(insert);
      }),
    ).rejects.toThrow(/23505|already exists|duplicate key/i);
    await expect(coreRuntime.role.count({ where: { key: 'isolation_probe_role' } })).resolves.toBe(0);
  });
});
