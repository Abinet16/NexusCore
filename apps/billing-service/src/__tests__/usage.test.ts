import { REDIS_KEYS } from '@nexuscore/contracts';

import { UsageFlushService } from '../modules/usage/application/usage-flush.service.js';
import { decodeRecordCursor, encodeRecordCursor, UsageService } from '../modules/usage/application/usage.service.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const PERIOD = '2026-12-01T00:00:00.000Z';

const snapshotOf = (hard: boolean, limit: number | null) => ({
  snapshot: {
    features: { 'meter.api_requests': { type: 'metered', enabled: true, limit, hard } },
    meterPeriods: { 'meter.api_requests': PERIOD },
  },
});

function fakeRedis(initial: Record<string, string> = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    multi: () => {
      let key = '';
      let by = 0;
      const chain = {
        incrby: (k: string, n: number) => ((key = k), (by = n), chain),
        expire: () => chain,
        exec: async () => {
          store.set(key, String(Number(store.get(key) ?? 0) + by));
          return [[null, Number(store.get(key))]];
        },
      };
      return chain;
    },
    scan: jest.fn(async () => ['0', [...store.keys()]] as [string, string[]]),
  };
}

describe('UsageService.consume', () => {
  const make = (snap: unknown, redis = fakeRedis(), repo: Record<string, unknown> = {}) => ({
    redis,
    service: new UsageService({ snapshot: async () => snap } as never, repo as never, redis as never),
  });

  it('counts soft meters past the limit', async () => {
    const { service, redis } = make(snapshotOf(false, 2));
    await service.consume(ORG, 'meter.api_requests', 2);
    expect(await service.consume(ORG, 'meter.api_requests', 1)).toMatchObject({ used: 3, limit: 2, applied: true });
    expect(redis.store.get(REDIS_KEYS.usageCounter(ORG, 'meter.api_requests', PERIOD))).toBe('3');
  });

  it('rejects over a hard limit without incrementing', async () => {
    const { service, redis } = make(snapshotOf(true, 2));
    await service.consume(ORG, 'meter.api_requests', 2);
    await expect(service.consume(ORG, 'meter.api_requests', 1)).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    expect(redis.store.get(REDIS_KEYS.usageCounter(ORG, 'meter.api_requests', PERIOD))).toBe('2');
  });

  it('does not apply a replayed idempotency key', async () => {
    const repo = {
      featureIds: async () => new Map([['meter.api_requests', { id: 'f', resetPeriod: 'BILLING_PERIOD' }]]),
      insertRecord: jest.fn().mockResolvedValueOnce('r1').mockResolvedValueOnce(null),
    };
    const { service } = make(snapshotOf(false, 10), fakeRedis(), repo);
    const opts = { idempotencyKey: 'k1' };
    expect((await service.consume(ORG, 'meter.api_requests', 5, opts)).applied).toBe(true);
    expect(await service.consume(ORG, 'meter.api_requests', 5, opts)).toMatchObject({ used: 5, applied: false });
  });

  it('rejects unknown meters and bad quantities', async () => {
    const { service } = make(snapshotOf(false, 10));
    await expect(service.consume(ORG, 'limit.members', 1)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(service.consume(ORG, 'meter.api_requests', 0)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});

describe('record cursor', () => {
  it('round-trips and rejects garbage', () => {
    const c = { createdAt: new Date('2026-12-01T10:00:00Z'), id: 'abc' };
    expect(decodeRecordCursor(encodeRecordCursor(c))).toEqual(c);
    expect(() => decodeRecordCursor('###')).toThrow();
  });
});

describe('UsageFlushService', () => {
  it('writes absolute totals, skips unknown features/accounts and malformed keys', async () => {
    const redis = fakeRedis({
      [REDIS_KEYS.usageCounter(ORG, 'meter.api_requests', PERIOD)]: '42',
      [REDIS_KEYS.usageCounter(ORG, 'meter.unknown', PERIOD)]: '1',
      'usage:garbage': '1',
    });
    const raiseCounter = jest.fn();
    const repo = {
      featureIds: async () => new Map([['meter.api_requests', { id: 'f1', resetPeriod: 'CALENDAR_MONTH' }]]),
      accountsExisting: async () => new Set([ORG]),
      raiseCounter,
      subscriptionPeriodEnd: async () => null,
    };
    const svc = new UsageFlushService(repo as never, redis as never);
    expect(await svc.flush()).toEqual({ scanned: 3, flushed: 1, skipped: 2 });
    expect(raiseCounter).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: ORG,
        featureId: 'f1',
        used: 42n,
        periodEnd: new Date('2027-01-01T00:00:00Z'),
      }),
    );
  });
});
