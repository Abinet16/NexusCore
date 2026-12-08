/**
 * Redis cache of compiled permission sets and org catalogs (AUTHORIZATION §7). Keys embed the org's
 * `authz_version`, so every RBAC / membership / module change (which bumps it) switches to fresh keys at
 * once; stale keys expire by TTL. Redis failures degrade to a database read (never to an allow).
 */
import { Inject, Injectable } from '@nestjs/common';
import { CACHE_TTL_SECONDS, type CompiledPermissionSet, REDIS_KEYS } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { LOGGER, permissionSetTtlSeconds, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

/** Cached catalog: `[permissionKey, scopableResourceTypes][]`. */
export type CachedCatalog = [string, string[]][];

@Injectable()
export class PermissionSetCache {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  private async read<T>(key: string): Promise<T | null> {
    try {
      const raw = await this.redis.get(key);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch (error) {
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
    return this.read(REDIS_KEYS.authzSet(orgId, membershipId, authzVersion));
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
    return this.read(REDIS_KEYS.authzCatalog(orgId, authzVersion));
  }

  putCatalog(orgId: string, authzVersion: number, catalog: CachedCatalog): Promise<void> {
    return this.write(REDIS_KEYS.authzCatalog(orgId, authzVersion), catalog, CACHE_TTL_SECONDS.authzCatalog);
  }
}
