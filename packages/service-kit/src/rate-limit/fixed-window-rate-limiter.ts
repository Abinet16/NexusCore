import { Inject, Injectable } from '@nestjs/common';
import { REDIS_KEYS } from '@nexuscore/contracts';

import { AppException } from '../http/app-exception.js';
import { REDIS_CLIENT, type Redis } from '../redis/redis.module.js';

export interface RateLimitOptions {
  windowSeconds?: number;
  /**
   * Let the request through when Redis is unavailable. Default false (fail closed) for public endpoints; true where
   * rejecting is worse than briefly not limiting (provider webhooks are retried, sign-in keeps its per-IP limit).
   */
  failOpen?: boolean;
}

/**
 * Redis fixed-window limiter for public endpoints (Better Auth limits its own routes per IP). Throws
 * `RATE_LIMITED` (429) with `retryAfterSeconds` once `limit` requests of `client` hit `bucket` within the window.
 */
@Injectable()
export class FixedWindowRateLimiter {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async consume(bucket: string, client: string, limit: number, options: RateLimitOptions = {}): Promise<void> {
    const windowSeconds = options.windowSeconds ?? 60;
    const key = REDIS_KEYS.rateLimit(bucket, client);
    let results: [Error | null, unknown][] | null;
    try {
      results = await this.redis.multi().incr(key).expire(key, windowSeconds, 'NX').ttl(key).exec();
    } catch (error) {
      if (options.failOpen) return;
      throw error;
    }
    const count = Number(results?.[0]?.[1] ?? (options.failOpen ? 0 : Number.POSITIVE_INFINITY));
    if (count > limit) {
      const ttl = Number(results?.[2]?.[1] ?? windowSeconds);
      throw new AppException('RATE_LIMITED', 'Too many requests.', { meta: { retryAfterSeconds: Math.max(1, ttl) } });
    }
  }
}
