/**
 * Redis cache of compiled permission sets and org catalogs (AUTHORIZATION §7). Keys embed the org's
 * `authz_version`, so every RBAC / membership / module change (which bumps it) switches to fresh keys at
 * once; stale keys expire by TTL. Redis failures degrade to a database read (never to an allow).
 */
import { Inject, Injectable } from '@nestjs/common';
import { CACHE_TTL_SECONDS, type CompiledPermissionSet, REDIS_KEYS } from '@nexuscore/contracts';
import { createCounter, type Logger } from '@nexuscore/observability';
import { LOGGER, permissionSetTtlSeconds, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

/** Cached catalog: `[permissionKey, scopableResourceTypes][]`. */
export type CachedCatalog = [string, string[]][];

export type AuthzCacheKind = 'set' | 'catalog';

export interface AuthzCacheCounters {
  hits: number;
  misses: number;
  /** Redis read errors (they also count as misses: the caller falls back to the database). */
  errors: number;
}

export interface AuthzCacheStats {
  since: string;
  set: AuthzCacheCounters & { hitRatio: number | null };
  catalog: AuthzCacheCounters & { hitRatio: number | null };
}

/** OTel mirror of the in-process counters (`nexuscore_authz_cache_lookups_total{cache,result}`). */
const lookups = createCounter('nexuscore.authz.cache.lookups', 'Authz Redis cache lookups', '{lookup}');

const ratio = ({ hits, misses }: AuthzCacheCounters): number | null =>
  hits + misses === 0 ? null : hits / (hits + misses);

@Injectable()
export class PermissionSetCache {
  /** In-process lookup counters (Redis lookups only; the per-request memo is not counted). Reset on restart. */
  private readonly counters: Record<AuthzCacheKind, AuthzCacheCounters> = {
    set: { hits: 0, misses: 0, errors: 0 },
    catalog: { hits: 0, misses: 0, errors: 0 },
  };
  private readonly since = new Date().toISOString();

  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Hit ratio of the Redis lookups since process start (AUTHORIZATION §7; read through the internal stats route). */
  stats(): AuthzCacheStats {
    const { set, catalog } = this.counters;
    return {
      since: this.since,
      set: { ...set, hitRatio: ratio(set) },
      catalog: { ...catalog, hitRatio: ratio(catalog) },
    };
  }

  private async read<T>(kind: AuthzCacheKind, key: string): Promise<T | null> {
    const counter = this.counters[kind];
    try {
      const raw = await this.redis.get(key);
      if (raw) {
        counter.hits++;
        lookups.add(1, { cache: kind, result: 'hit' });
        return JSON.parse(raw) as T;
      }
      counter.misses++;
      lookups.add(1, { cache: kind, result: 'miss' });
      return null;
    } catch (error) {
      counter.misses++;
      counter.errors++;
      lookups.add(1, { cache: kind, result: 'error' });
      this.logger.warn({ err: error, key }, 'authz cache read failed');
      return null;
    }
  }

  private async write(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      await this.redis.set(key, JSON.stringify(value), 'EX', ttlSeconds);
    } catch (error) {
      this.logger.warn({ err: error, key }, 'authz cache write failed');
    }
  }

  getSet(orgId: string, membershipId: string, authzVersion: number): Promise<CompiledPermissionSet | null> {
    return this.read('set', REDIS_KEYS.authzSet(orgId, membershipId, authzVersion));
  }

  async putSet(orgId: string, membershipId: string, authzVersion: number, set: CompiledPermissionSet): Promise<void> {
    if (set.nextExpiry && Date.parse(set.nextExpiry) <= Date.now()) return;
    await this.write(
      REDIS_KEYS.authzSet(orgId, membershipId, authzVersion),
      set,
      permissionSetTtlSeconds(set, CACHE_TTL_SECONDS.authzSet),
    );
  }

  getCatalog(orgId: string, authzVersion: number): Promise<CachedCatalog | null> {
    return this.read('catalog', REDIS_KEYS.authzCatalog(orgId, authzVersion));
  }

  putCatalog(orgId: string, authzVersion: number, catalog: CachedCatalog): Promise<void> {
    return this.write(REDIS_KEYS.authzCatalog(orgId, authzVersion), catalog, CACHE_TTL_SECONDS.authzCatalog);
  }
}
