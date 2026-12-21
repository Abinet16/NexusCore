import { createSystemClient, RLS_BYPASS_SETTING, RLS_ORG_SETTING, unwrapRlsClient } from '../tenancy/rls.js';
import { createTenantScopedClient, tenantModelsFromDmmf } from '../tenancy/tenant-scope.js';

const ORG = '0193a000-0000-7000-8000-00000000000a';
const models = tenantModelsFromDmmf({
  models: [
    {
      name: 'Membership',
      fields: [
        { name: 'id', kind: 'scalar', isRequired: true },
        { name: 'organizationId', kind: 'scalar', isRequired: true },
      ],
    },
  ],
});

/** Fake Prisma root client + interactive transactions, recording the SQL context and the operations in order. */
function fakePrisma() {
  const log: string[] = [];
  const executeRaw = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join('?');
    if (sql.includes('set_config')) log.push(`set org=${String(values[1])} bypass=${String(values[3])}`);
    else log.push(`raw ${sql}`);
    return Promise.resolve(1);
  };
  const delegate = (name: string) => ({
    findMany: (args: unknown) => {
      log.push(`${name}.findMany ${JSON.stringify(args)}`);
      return Promise.resolve([]);
    },
  });
  const make = (isRoot: boolean) => {
    const c: Record<string, unknown> = {
      membership: delegate('membership'),
      user: delegate('user'),
      $executeRaw: executeRaw,
      $queryRaw: executeRaw,
    };
    if (isRoot) {
      c.$transaction = async (arg: unknown) => {
        if (typeof arg === 'function') return (arg as (tx: unknown) => unknown)(make(false));
        log.push('batch');
        return Promise.all(arg as Promise<unknown>[]);
      };
    }
    return c;
  };
  return { client: make(true), log, make };
}

describe('RLS context (rls.ts)', () => {
  it('root client: a tenant operation runs as a batch [set org context, op]', async () => {
    const { client, log } = fakePrisma();
    const scoped = createTenantScopedClient(client, ORG, models, { rls: true }) as typeof client & {
      membership: { findMany(a: unknown): Promise<unknown> };
    };
    await scoped.membership.findMany({ where: { id: 'x' } });
    expect(log[0]).toBe(`set org=${ORG} bypass=`);
    expect(log[1]).toMatch(/^membership\.findMany/);
    expect(log).toContain('batch');
  });

  it('without the rls option nothing is set (unit-test and non-Postgres use)', async () => {
    const { client, log } = fakePrisma();
    const scoped = createTenantScopedClient(client, ORG, models) as typeof client & {
      membership: { findMany(a: unknown): Promise<unknown> };
    };
    await scoped.membership.findMany(undefined);
    expect(log.some((l) => l.startsWith('set '))).toBe(false);
  });

  it('system client sets the bypass (and clears the org); the tenant client unwraps it instead of layering', async () => {
    const { client, log } = fakePrisma();
    const system = createSystemClient(client) as typeof client & { membership: { findMany(): Promise<unknown> } };
    await system.membership.findMany();
    expect(log[0]).toBe('set org= bypass=on');
    expect(unwrapRlsClient(system)).toBe(client);

    log.length = 0;
    const scoped = createTenantScopedClient(system, ORG, models, { rls: true }) as typeof client & {
      membership: { findMany(): Promise<unknown> };
    };
    await scoped.membership.findMany();
    expect(log[0]).toBe(`set org=${ORG} bypass=`);
  });

  it('global models and raw SQL also run in the context (relation selects can read tenant tables)', async () => {
    const { client, log } = fakePrisma();
    const scoped = createTenantScopedClient(client, ORG, models, { rls: true }) as typeof client & {
      user: { findMany(): Promise<unknown> };
      $queryRaw(s: TemplateStringsArray): Promise<unknown>;
    };
    await scoped.user.findMany();
    await scoped.$queryRaw`SELECT 1`;
    expect(log.filter((l) => l.startsWith('set '))).toHaveLength(2);
  });

  it('interactive transaction: the context is set once per change and switches between tenant and system', async () => {
    const { client, log } = fakePrisma();
    type Tx = typeof client & { membership: { findMany(): Promise<unknown> } };
    await (client.$transaction as (fn: (tx: Tx) => Promise<void>) => Promise<void>)(async (tx) => {
      const scoped = createTenantScopedClient(tx, ORG, models, { rls: true });
      const system = createSystemClient(tx);
      await scoped.membership.findMany();
      await scoped.membership.findMany();
      await system.membership.findMany();
      await Promise.all([scoped.membership.findMany(), system.membership.findMany()]);
    });
    expect(log.filter((l) => l.startsWith('set '))).toEqual([
      `set org=${ORG} bypass=`,
      'set org= bypass=on',
      `set org=${ORG} bypass=`,
      'set org= bypass=on',
    ]);
    // every query ran directly after the matching context
    const seq = log.filter((l) => l.startsWith('set ') || l.startsWith('membership'));
    expect(seq.map((l) => l.split(' ')[0])).toEqual([
      'set',
      'membership.findMany',
      'membership.findMany',
      'set',
      'membership.findMany',
      'set',
      'membership.findMany',
      'set',
      'membership.findMany',
    ]);
  });

  it('the system client rejects the array form of $transaction', () => {
    const { client } = fakePrisma();
    expect(() => (createSystemClient(client) as { $transaction: (a: unknown[]) => unknown }).$transaction([])).toThrow(
      /interactive form/,
    );
  });

  it('exposes the setting names used by the policies', () => {
    expect(RLS_ORG_SETTING).toBe('app.current_organization_id');
    expect(RLS_BYPASS_SETTING).toBe('app.bypass_rls');
  });
});
