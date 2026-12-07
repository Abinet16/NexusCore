/**
 * `jti` replay protection (ADR-0014): each token id is accepted once per receiver for
 * `CACHE_TTL_SECONDS.serviceTokenJti` (≥ max TTL + clock leeway).
 */
import { REDIS_KEYS } from '@nexuscore/contracts';
import type { Redis } from 'ioredis';

export interface ReplayStore {
  /** Atomically records `jti`; returns false if it was already seen (replay). */
  claim(jti: string, ttlSeconds: number): Promise<boolean>;
}

export class RedisReplayStore implements ReplayStore {
  constructor(private readonly redis: Redis) {}

  async claim(jti: string, ttlSeconds: number): Promise<boolean> {
    const result = await this.redis.set(REDIS_KEYS.serviceTokenJti(jti), '1', 'EX', ttlSeconds, 'NX');
    return result === 'OK';
  }
}

/** Process-local store for unit tests. */
export class MemoryReplayStore implements ReplayStore {
  private readonly seen = new Map<string, number>();

  constructor(private readonly now: () => number = Date.now) {}

  async claim(jti: string, ttlSeconds: number): Promise<boolean> {
    const t = this.now();
    for (const [key, expires] of this.seen) if (expires <= t) this.seen.delete(key);
    if (this.seen.has(jti)) return false;
    this.seen.set(jti, t + ttlSeconds * 1000);
    return true;
  }
}
