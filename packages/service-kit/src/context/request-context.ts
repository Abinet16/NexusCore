/**
 * Request-scoped context (CLS) backed by AsyncLocalStorage. Populated by
 * {@link requestContextMiddleware} for HTTP, and by `RequestContext.run` for jobs/consumers.
 * Read by the logger mixin, the exception filter, the outbox writer and InternalHttpClient.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

import type { ServiceName } from '@nexuscore/contracts';

export interface RequestContextStore {
  requestId: string;
  userId?: string;
  organizationId?: string;
  membershipId?: string;
  /** Internal API calls: authenticated calling service (ServiceTokenGuard). */
  caller?: ServiceName;
  /** Client address / user agent (audit enrichment only; never logged by `logFields`). */
  ipAddress?: string;
  userAgent?: string;
}

const storage = new AsyncLocalStorage<RequestContextStore>();

export const RequestContext = {
  run<T>(store: RequestContextStore, fn: () => T): T {
    return storage.run(store, fn);
  },
  get(): RequestContextStore | undefined {
    return storage.getStore();
  },
  requestId(): string | undefined {
    return storage.getStore()?.requestId;
  },
  /** Mutates the current store (no-op outside a context). */
  set<K extends keyof RequestContextStore>(key: K, value: RequestContextStore[K]): void {
    const store = storage.getStore();
    if (store) store[key] = value;
  },
  /** Fields for structured logs (no PII). */
  logFields(): Record<string, unknown> | undefined {
    const store = storage.getStore();
    if (!store) return undefined;
    const fields: Record<string, unknown> = { requestId: store.requestId };
    if (store.userId) fields.userId = store.userId;
    if (store.organizationId) fields.organizationId = store.organizationId;
    if (store.membershipId) fields.membershipId = store.membershipId;
    if (store.caller) fields.caller = store.caller;
    return fields;
  },
};
