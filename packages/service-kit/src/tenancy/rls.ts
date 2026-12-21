/**
 * Postgres Row-Level Security context (docs/MULTI-TENANCY.md §8, P11-2) — the database-side safety net
 * behind the tenant-scoped client.
 *
 * Every tenant table carries a policy keyed on two transaction-local settings:
 *
 *   app.current_organization_id  the tenant a request acts for (uuid text)
 *   app.bypass_rls               'on' only for system code that legitimately crosses tenants
 *
 * No setting → no rows visible, writes rejected (fail closed). The settings are always applied with
 * `set_config(name, value, true)` (transaction-local), so a pooled connection never carries a context into
 * the next use. Each call sets *both* settings, so a tenant context can never inherit an earlier bypass on
 * the same transaction (and vice versa).
 *
 * How the context reaches the right connection with Prisma 6:
 *   - root client (has `$transaction`)  → the operation runs as a batch `$transaction([set_config, op])`
 *     (one engine round trip, BEGIN/SET/op/COMMIT on one connection);
 *   - interactive transaction client    → `set_config` is issued once per transaction and context change
 *     (tracked per transaction object), operations on one transaction are serialised.
 *
 * Two public entry points: the tenant-scoped client (`createTenantScopedClient(..., { rls: true })`) sets the
 * organization context; {@link createSystemClient} sets the bypass for the documented system paths.
 */

export const RLS_ORG_SETTING = 'app.current_organization_id';
export const RLS_BYPASS_SETTING = 'app.bypass_rls';

export type RlsContext = { readonly organizationId: string } | { readonly system: true };

/** Exposes the unwrapped client behind a context proxy (tenant-scoped clients re-wrap the raw one). */
export const RLS_RAW = Symbol.for('nexuscore.rls.raw-client');

export const unwrapRlsClient = <T extends object>(client: T): T =>
  ((client as Record<symbol, unknown>)[RLS_RAW] as T | undefined) ?? client;

type AnyFn = (...args: unknown[]) => unknown;
type SqlTag = (strings: TemplateStringsArray, ...values: unknown[]) => PromiseLike<unknown>;

interface PrismaLike {
  $executeRaw: SqlTag;
  $transaction?: AnyFn;
}

const isRoot = (client: object): boolean => typeof (client as PrismaLike).$transaction === 'function';

const contextValues = (ctx: RlsContext): [string, string] => ('system' in ctx ? ['', 'on'] : [ctx.organizationId, '']);

const setContextQuery = (client: PrismaLike, ctx: RlsContext) => {
  const [org, bypass] = contextValues(ctx);
  return client.$executeRaw`SELECT set_config(${RLS_ORG_SETTING}, ${org}, true), set_config(${RLS_BYPASS_SETTING}, ${bypass}, true)`;
};

interface TxState {
  key: string;
  /** Tail of the per-transaction operation queue. */
  tail: Promise<unknown>;
}
const txStates = new WeakMap<object, TxState>();

/**
 * Runs `op` (which issues exactly one Prisma operation on `client`) under `ctx`.
 * `op` must be lazy: it is called once, after the context is in place.
 */
export function runInRlsContext<T>(client: object, ctx: RlsContext, op: () => PromiseLike<T>): Promise<T> {
  const prisma = client as PrismaLike;
  if (isRoot(client)) {
    const batch = (prisma.$transaction as AnyFn)([setContextQuery(prisma, ctx), op()]) as Promise<unknown[]>;
    return batch.then((results) => results[1] as T);
  }
  // Interactive transaction: one SET per context change; operations on a transaction run one at a time so a
  // concurrent operation under another context cannot flip the setting between our SET and our query.
  const key = 'system' in ctx ? 'system' : `org:${ctx.organizationId}`;
  let state = txStates.get(client);
  if (!state) {
    state = { key: '', tail: Promise.resolve() };
    txStates.set(client, state);
  }
  const st = state;
  const run = async (): Promise<T> => {
    if (st.key !== key) {
      await setContextQuery(prisma, ctx);
      st.key = key;
    }
    return await op();
  };
  const result = st.tail.then(run, run);
  st.tail = result.catch(() => undefined);
  return result;
}

const SQL_TAGS = new Set(['$queryRaw', '$executeRaw']);
const SQL_UNSAFE = new Set(['$queryRawUnsafe', '$executeRawUnsafe']);

/** Context-wrapped raw SQL entry points (`$queryRaw`, `$executeRaw`, `...Unsafe`) of `target`. */
export function rlsRawMethod(target: object, prop: string, ctx: RlsContext): AnyFn | undefined {
  if (!SQL_TAGS.has(prop) && !SQL_UNSAFE.has(prop)) return undefined;
  const fn = (target as Record<string, AnyFn>)[prop];
  if (typeof fn !== 'function') return undefined;
  return (...args: unknown[]) => runInRlsContext(target, ctx, () => fn.apply(target, args) as PromiseLike<unknown>);
}

/** True for Prisma model delegates (`client.user`, `client.membership`, ...): public object props. */
export const isModelDelegate = (prop: string | symbol, value: unknown): value is object =>
  typeof prop === 'string' &&
  !prop.startsWith('$') &&
  !prop.startsWith('_') &&
  typeof value === 'object' &&
  value !== null;

/** Wraps every method of a model delegate so it runs under `ctx`. */
export function rlsDelegate(client: object, delegate: object, ctx: RlsContext): object {
  return new Proxy(delegate, {
    get(target, method) {
      const fn: unknown = Reflect.get(target, method, target);
      if (typeof method !== 'string' || typeof fn !== 'function') return fn;
      return (...args: unknown[]) =>
        runInRlsContext(client, ctx, () => (fn as AnyFn).apply(target, args) as PromiseLike<unknown>);
    },
  });
}

/**
 * SYSTEM client: sets `app.bypass_rls = on` for every model operation and raw query, so platform/system
 * code (admin lists, outbox relay, worker scans, renewals, registry sync, webhook correlation, retention
 * jobs) can cross tenants. Every use is a deliberate, reviewed path (docs/MULTI-TENANCY.md §8.3): request
 * code reaches tenant tables through `createTenantClient(...)` instead. All model delegates are wrapped (not
 * only tenant-owned ones) because a relation select/filter from a global model reads RLS-protected tables
 * too. `$transaction(fn)` hands `fn` a system transaction client; the array form is not supported.
 */
export function createSystemClient<T extends object>(client: T): T {
  const raw = unwrapRlsClient(client);
  const ctx: RlsContext = { system: true };
  const delegates = new Map<string, object>();
  return new Proxy(raw, {
    get(target, prop) {
      if (prop === RLS_RAW) return target;
      const value: unknown = Reflect.get(target, prop, target);
      if (isModelDelegate(prop, value)) {
        let wrapped = delegates.get(prop as string);
        if (!wrapped) {
          wrapped = rlsDelegate(target, value, ctx);
          delegates.set(prop as string, wrapped);
        }
        return wrapped;
      }
      if (typeof prop !== 'string') return value;
      const rawMethod = rlsRawMethod(target, prop, ctx);
      if (rawMethod) return rawMethod;
      if (prop === '$transaction' && typeof value === 'function') {
        return (arg: unknown, options?: unknown) => {
          if (typeof arg !== 'function')
            throw new TypeError('createSystemClient: $transaction([...]) is not supported — use the interactive form');
          return (value as AnyFn).call(
            target,
            (tx: object) => (arg as (tx: object) => unknown)(createSystemClient(tx)),
            options,
          );
        };
      }
      return typeof value === 'function' ? (value as AnyFn).bind(target) : value;
    },
  });
}
