/**
 * Tenant-scoped Prisma access (docs/MULTI-TENANCY.md §4.1, ADR-0011) — the data-layer safety net behind
 * the repository contract.
 *
 * `createTenantScopedClient(client, organizationId, TENANT_MODELS)` wraps a Prisma client **or an
 * interactive-transaction client** (which Prisma's `$extends` cannot wrap) and rewrites every operation
 * on a tenant-owned model (`organization_id NOT NULL`, metadata generated from each schema's DMMF by
 * `@nexuscore/db-core` / `@nexuscore/db-billing`):
 *
 *   findMany/findFirst[OrThrow]/count/aggregate/groupBy/updateMany[AndReturn]/deleteMany
 *       → where = { AND: [where, { organizationId }] }
 *   findUnique[OrThrow]/update/delete/upsert
 *       → `organizationId` added to the unique `where` (Prisma ≥ 5 extended unique filters), so a row of
 *         another tenant behaves exactly like a missing row (null / P2025 → 404, no existence oracle)
 *   create/createMany[AndReturn]/upsert.create
 *       → data.organizationId = organizationId (a different value throws)
 *   update data that changes organizationId, and nested writes through relation fields → throw
 *   any other delegate method → throw (default deny)
 *
 * Global and hybrid models are passed through untouched; their repositories filter explicitly.
 * `$transaction(fn)` on a scoped client hands `fn` a scoped transaction client.
 *
 * With `{ rls: true }` (P11-2) every operation on a tenant model — and `$queryRaw`/`$executeRaw` — additionally
 * runs under the Postgres RLS context of the organization (see ./rls.ts), so even a query that slipped past the
 * rewrite above cannot touch another tenant's rows.
 */
import {
  isModelDelegate,
  RLS_RAW,
  type RlsContext,
  rlsDelegate,
  rlsRawMethod,
  runInRlsContext,
  unwrapRlsClient,
} from './rls.js';

export interface TenantModelMetadata {
  /** Prisma model name, e.g. `MembershipRole`. */
  readonly model: string;
  /** Relation field names of the model (nested writes through them are forbidden). */
  readonly relationFields: readonly string[];
}

/** Keyed by Prisma delegate name (camelCase model name, e.g. `membershipRole`). */
export type TenantModelMap = Readonly<Record<string, TenantModelMetadata>>;

/** Raised when a tenant-scoped client is asked to do something that could cross the tenant boundary. */
export class TenantIsolationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TenantIsolationError';
  }
}

/** Minimal structural view of Prisma's DMMF (`Prisma.dmmf.datamodel`). */
export interface DmmfLike {
  models: readonly {
    name: string;
    fields: readonly { name: string; kind: string; isRequired: boolean }[];
  }[];
}

/** Builds {@link TenantModelMap} from a schema's DMMF: models with a required scalar `organizationId`. */
export function tenantModelsFromDmmf(datamodel: DmmfLike): TenantModelMap {
  const map: Record<string, TenantModelMetadata> = {};
  for (const model of datamodel.models) {
    const tenantColumn = model.fields.find((f) => f.name === 'organizationId' && f.kind === 'scalar');
    if (!tenantColumn?.isRequired) continue;
    const delegate = model.name.charAt(0).toLowerCase() + model.name.slice(1);
    map[delegate] = {
      model: model.name,
      relationFields: model.fields.filter((f) => f.kind === 'object').map((f) => f.name),
    };
  }
  return Object.freeze(map);
}

type Args = Record<string, unknown> | undefined;

const WHERE_SCOPED = new Set([
  'findMany',
  'findFirst',
  'findFirstOrThrow',
  'count',
  'aggregate',
  'groupBy',
  'updateMany',
  'updateManyAndReturn',
  'deleteMany',
]);
const UNIQUE_SCOPED = new Set(['findUnique', 'findUniqueOrThrow', 'update', 'delete', 'upsert']);
const CREATES = new Set(['create', 'createMany', 'createManyAndReturn']);
const WRITES_DATA = new Set(['update', 'updateMany', 'updateManyAndReturn']);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

class Scoper {
  constructor(
    private readonly organizationId: string,
    private readonly delegate: string,
    private readonly meta: TenantModelMetadata,
  ) {}

  rewrite(operation: string, args: Args): Args {
    const a: Record<string, unknown> = { ...(args ?? {}) };
    if (WHERE_SCOPED.has(operation)) {
      a.where =
        a.where === undefined
          ? { organizationId: this.organizationId }
          : { AND: [a.where, { organizationId: this.organizationId }] };
      if (WRITES_DATA.has(operation)) this.checkUpdateData(a.data);
      return a;
    }
    if (UNIQUE_SCOPED.has(operation)) {
      const where = isRecord(a.where) ? a.where : {};
      if (where.organizationId !== undefined && where.organizationId !== this.organizationId)
        throw this.error(`${operation}: where.organizationId belongs to another tenant`);
      a.where = { ...where, organizationId: this.organizationId };
      if (operation === 'update') this.checkUpdateData(a.data);
      if (operation === 'upsert') {
        a.create = this.scopeCreateData(a.create);
        this.checkUpdateData(a.update);
      }
      return a;
    }
    if (CREATES.has(operation)) {
      a.data = Array.isArray(a.data) ? a.data.map((row) => this.scopeCreateData(row)) : this.scopeCreateData(a.data);
      return a;
    }
    throw this.error(`operation "${operation}" is not supported on a tenant-scoped client`);
  }

  private scopeCreateData(data: unknown): Record<string, unknown> {
    if (!isRecord(data)) throw this.error('create: data must be an object');
    this.forbidNestedWrites(data);
    if (data.organizationId !== undefined && data.organizationId !== this.organizationId)
      throw this.error('create: data.organizationId belongs to another tenant');
    return { ...data, organizationId: this.organizationId };
  }

  private checkUpdateData(data: unknown): void {
    if (data === undefined) return;
    if (!isRecord(data)) return; // Prisma validates shape
    this.forbidNestedWrites(data);
    if (data.organizationId !== undefined && data.organizationId !== this.organizationId)
      throw this.error('update: organizationId cannot be changed');
  }

  private forbidNestedWrites(data: Record<string, unknown>): void {
    const nested = this.meta.relationFields.find((field) => data[field] !== undefined);
    if (nested) throw this.error(`nested write through relation "${nested}" — use the related repository`);
  }

  private error(message: string): TenantIsolationError {
    return new TenantIsolationError(`[tenant ${this.organizationId}] ${this.delegate}.${message}`);
  }
}

type AnyFn = (...args: unknown[]) => unknown;

function scopeDelegate(delegate: object, scoper: Scoper, rls?: { client: object; ctx: RlsContext }): object {
  return new Proxy(delegate, {
    get(target, prop, receiver) {
      const value: unknown = Reflect.get(target, prop, receiver);
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      return (args?: Args) => {
        const rewritten = scoper.rewrite(prop, args);
        const call = () => (value as AnyFn).call(target, rewritten) as PromiseLike<unknown>;
        return rls ? runInRlsContext(rls.client, rls.ctx, call) : call();
      };
    },
  });
}

export interface TenantScopeOptions {
  /** Also run every tenant-model operation and raw query under the organization's Postgres RLS context. */
  readonly rls?: boolean;
}

/**
 * Returns `client` with tenant isolation applied to every model in `models` (see file header).
 * `client` may be a full Prisma client or an interactive transaction client.
 */
export function createTenantScopedClient<T extends object>(
  client: T,
  organizationId: string,
  models: TenantModelMap,
  scopeOptions: TenantScopeOptions = {},
): T {
  if (!organizationId) throw new TenantIsolationError('organizationId is required for a tenant-scoped client');
  const raw = unwrapRlsClient(client); // never layer the tenant context over a system (bypass) client
  const rls = scopeOptions.rls ? { client: raw, ctx: { organizationId } as RlsContext } : undefined;
  const delegates = new Map<string, object>();
  return new Proxy(raw, {
    get(target, prop) {
      if (prop === RLS_RAW) return target;
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof prop !== 'string') return value;
      const meta = models[prop];
      if (meta && typeof value === 'object' && value !== null) {
        let scoped = delegates.get(prop);
        if (!scoped) {
          scoped = scopeDelegate(value, new Scoper(organizationId, prop, meta), rls);
          delegates.set(prop, scoped);
        }
        return scoped;
      }
      const rawMethod = rls ? rlsRawMethod(target, prop, rls.ctx) : undefined;
      if (rawMethod) return rawMethod;
      if (prop === '$transaction' && typeof value === 'function') {
        return (arg: unknown, options?: unknown) =>
          typeof arg === 'function'
            ? (value as AnyFn).call(
                target,
                (tx: object) =>
                  (arg as (tx: object) => unknown)(createTenantScopedClient(tx, organizationId, models, scopeOptions)),
                options,
              )
            : (value as AnyFn).call(target, arg, options);
      }
      // Global/hybrid model: no rewrite, but under RLS it still runs in the org context (its relation
      // selects/filters may read tenant-owned tables).
      if (rls && isModelDelegate(prop, value)) {
        let wrapped = delegates.get(prop);
        if (!wrapped) {
          wrapped = rlsDelegate(rls.client, value, rls.ctx);
          delegates.set(prop, wrapped);
        }
        return wrapped;
      }
      return typeof value === 'function' ? (value as AnyFn).bind(target) : value;
    },
  });
}
