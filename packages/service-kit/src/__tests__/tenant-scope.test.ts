import { createTenantScopedClient, TenantIsolationError, tenantModelsFromDmmf } from '../tenancy/tenant-scope.js';

const ORG = '0193a000-0000-7000-8000-00000000000a';
const OTHER = '0193a000-0000-7000-8000-00000000000b';

const models = tenantModelsFromDmmf({
  models: [
    {
      name: 'Membership',
      fields: [
        { name: 'id', kind: 'scalar', isRequired: true },
        { name: 'organizationId', kind: 'scalar', isRequired: true },
        { name: 'organization', kind: 'object', isRequired: true },
        { name: 'roles', kind: 'object', isRequired: false },
      ],
    },
    {
      name: 'AuditLog', // hybrid: nullable organizationId → not a tenant model
      fields: [{ name: 'organizationId', kind: 'scalar', isRequired: false }],
    },
    { name: 'User', fields: [{ name: 'id', kind: 'scalar', isRequired: true }] },
  ],
});

type Op = (args?: unknown) => Promise<unknown>;
type Delegate = Record<
  'findMany' | 'findFirst' | 'findUnique' | 'count' | 'create' | 'createMany' | 'update' | 'updateMany' | 'deleteMany',
  Op
>;
interface FakeClient {
  membership: Delegate;
  auditLog: Delegate;
  user: Delegate;
  $transaction<R>(fn: (tx: FakeClient) => Promise<R>): Promise<R>;
  $queryRaw(): Promise<unknown[]>;
}

/** Fake Prisma client recording the args each delegate method receives. */
function fakeClient() {
  const calls: { model: string; op: string; args: unknown }[] = [];
  const delegate = (model: string): Delegate =>
    new Proxy({} as Delegate, {
      get: (_t, op: string) => (args: unknown) => {
        calls.push({ model, op, args });
        return Promise.resolve(args);
      },
    });
  const client: FakeClient = {
    membership: delegate('membership'),
    auditLog: delegate('auditLog'),
    user: delegate('user'),
    $transaction: (fn) => fn(client),
    $queryRaw: () => Promise.resolve([]),
  };
  return { client, calls };
}

describe('tenantModelsFromDmmf', () => {
  it('selects models with a required organizationId and records relation fields', () => {
    expect(Object.keys(models)).toEqual(['membership']);
    expect(models.membership).toEqual({ model: 'Membership', relationFields: ['organization', 'roles'] });
  });
});

describe('createTenantScopedClient', () => {
  it('ANDs the tenant filter into list/aggregate/bulk operations', async () => {
    const { client, calls } = fakeClient();
    const db = createTenantScopedClient(client, ORG, models);
    await db.membership.findMany({ where: { userId: 'u1' } } as never);
    await (db.membership as unknown as { count: () => Promise<unknown> }).count();
    await db.membership.deleteMany({ where: { status: 'REMOVED' } } as never);
    expect(calls.map((c) => c.args)).toEqual([
      { where: { AND: [{ userId: 'u1' }, { organizationId: ORG }] } },
      { where: { organizationId: ORG } },
      { where: { AND: [{ status: 'REMOVED' }, { organizationId: ORG }] } },
    ]);
  });

  it('adds organizationId to unique lookups so foreign rows look missing', async () => {
    const { client, calls } = fakeClient();
    const db = createTenantScopedClient(client, ORG, models);
    await db.membership.findUnique({ where: { id: 'm1' } } as never);
    await db.membership.update({ where: { id: 'm1' }, data: { status: 'SUSPENDED' } } as never);
    expect(calls[0]!.args).toEqual({ where: { id: 'm1', organizationId: ORG } });
    expect(calls[1]!.args).toEqual({ where: { id: 'm1', organizationId: ORG }, data: { status: 'SUSPENDED' } });
  });

  it('stamps organizationId on creates and rejects a foreign one', async () => {
    const { client, calls } = fakeClient();
    const db = createTenantScopedClient(client, ORG, models);
    await db.membership.create({ data: { userId: 'u1' } } as never);
    await db.membership.createMany({ data: [{ userId: 'u1' }, { userId: 'u2', organizationId: ORG }] } as never);
    expect(calls[0]!.args).toEqual({ data: { userId: 'u1', organizationId: ORG } });
    expect(calls[1]!.args).toEqual({
      data: [
        { userId: 'u1', organizationId: ORG },
        { userId: 'u2', organizationId: ORG },
      ],
    });
    expect(() => db.membership.create({ data: { userId: 'u3', organizationId: OTHER } } as never)).toThrow(
      TenantIsolationError,
    );
  });

  it('forbids moving rows to another tenant, nested writes and unknown operations', () => {
    const { client } = fakeClient();
    const db = createTenantScopedClient(client, ORG, models);
    expect(() => db.membership.updateMany({ where: {}, data: { organizationId: OTHER } } as never)).toThrow(
      /cannot be changed/,
    );
    expect(() => db.membership.create({ data: { userId: 'u1', roles: { create: [] } } } as never)).toThrow(
      /nested write/,
    );
    expect(() => db.membership.findUnique({ where: { id: 'm1', organizationId: OTHER } } as never)).toThrow(
      TenantIsolationError,
    );
    expect(() => (db.membership as unknown as { aggregateRaw: () => unknown }).aggregateRaw()).toThrow(/not supported/);
  });

  it('passes global and hybrid models through untouched and scopes transaction clients', async () => {
    const { client, calls } = fakeClient();
    const db = createTenantScopedClient(client, ORG, models);
    await db.user.findMany({ where: { id: 'u1' } } as never);
    await db.auditLog.findMany({ where: { organizationId: null } } as never);
    await db.$transaction((tx) => tx.membership.findFirst({ where: { id: 'm1' } } as never));
    expect(calls.map((c) => c.args)).toEqual([
      { where: { id: 'u1' } },
      { where: { organizationId: null } },
      { where: { AND: [{ id: 'm1' }, { organizationId: ORG }] } },
    ]);
  });

  it('requires an organization id', () => {
    expect(() => createTenantScopedClient({}, '', models)).toThrow(TenantIsolationError);
  });
});
