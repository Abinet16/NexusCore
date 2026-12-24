/** FixedWindowRateLimiter (SECURITY-REVIEW-P11 R-3/R-4): counting, Retry-After, fail-closed vs fail-open. */
import { AppException } from '../http/app-exception.js';
import { FixedWindowRateLimiter } from '../rate-limit/fixed-window-rate-limiter.js';
import type { Redis } from '../redis/redis.module.js';

/** The MULTI/EXEC chain the limiter uses, backed by an in-memory counter (or failing). */
function fakeRedis(options: { fail?: boolean } = {}) {
  const counts = new Map<string, number>();
  const expiries: { key: string; seconds: number }[] = [];
  const redis = {
    multi() {
      let key = '';
      const chain = {
        incr: (k: string) => ((key = k), chain),
        expire: (k: string, seconds: number) => (expiries.push({ key: k, seconds }), chain),
        ttl: () => chain,
        exec: async () => {
          if (options.fail) throw new Error('connection refused');
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          return [
            [null, count],
            [null, 1],
            [null, 42],
          ];
        },
      };
      return chain;
    },
  };
  return { redis: redis as unknown as Redis, counts, expiries };
}

describe('FixedWindowRateLimiter', () => {
  it('allows `limit` requests per bucket and client, then throws RATE_LIMITED with retryAfterSeconds', async () => {
    const { redis } = fakeRedis();
    const limiter = new FixedWindowRateLimiter(redis);
    for (let i = 0; i < 3; i++) await limiter.consume('plans', '198.51.100.1', 3);
    const error = await limiter.consume('plans', '198.51.100.1', 3).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppException);
    expect((error as AppException).code).toBe('RATE_LIMITED');
    expect((error as AppException).meta).toEqual({ retryAfterSeconds: 42 });
    await expect(limiter.consume('plans', '198.51.100.2', 3)).resolves.toBeUndefined();
    await expect(limiter.consume('webhooks', '198.51.100.1', 3)).resolves.toBeUndefined();
  });

  it('uses the given window (default 60 s)', async () => {
    const { redis, expiries } = fakeRedis();
    const limiter = new FixedWindowRateLimiter(redis);
    await limiter.consume('a', 'c', 5);
    await limiter.consume('b', 'c', 5, { windowSeconds: 900 });
    expect(expiries.map((e) => e.seconds)).toEqual([60, 900]);
  });

  it('fails closed on Redis errors by default and open when asked', async () => {
    const limiter = new FixedWindowRateLimiter(fakeRedis({ fail: true }).redis);
    await expect(limiter.consume('plans', 'c', 5)).rejects.toThrow('connection refused');
    await expect(limiter.consume('webhooks', 'c', 5, { failOpen: true })).resolves.toBeUndefined();
  });
});
