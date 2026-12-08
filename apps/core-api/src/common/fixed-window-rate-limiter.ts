import { Inject, Injectable } from '@nestjs/common';
import { REDIS_KEYS } from '@nexuscore/contracts';
import { AppException, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

/**
 * Redis fixed-window limiter for public NexusCore endpoints (Better Auth limits its own routes). Fails
 * closed on Redis errors (the guarded endpoints are public).
 */
@Injectable()
export class FixedWindowRateLimiter {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async consume(bucket: string, client: string, limit: number, windowSeconds = 60): Promise<void> {
    const key = REDIS_KEYS.rateLimit(bucket, client);
    const results = await this.redis.multi().incr(key).expire(key, windowSeconds, 'NX').ttl(key).exec();
    const count = Number(results?.[0]?.[1] ?? Number.POSITIVE_INFINITY);
    if (count > limit) {
      const ttl = Number(results?.[2]?.[1] ?? windowSeconds);
      throw new AppException('RATE_LIMITED', 'Too many requests.', { meta: { retryAfterSeconds: Math.max(1, ttl) } });
    }
  }
}
