import type { CompiledPermissionSet } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import type { Redis } from '@nexuscore/service-kit';

import { PermissionSetCache } from '../modules/authorization/application/permission-set.cache.js';

const set: CompiledPermissionSet = {
  orgGrants: ['members.read'],
  scopedGrants: [],
  orgDenies: [],
  scopedDenies: [],
  nextExpiry: null,
};

function build(redis: Partial<Record<'get' | 'set', jest.Mock>>) {
  const logger = { warn: jest.fn() } as unknown as Logger;
  return new PermissionSetCache(redis as unknown as Redis, logger);
}

describe('PermissionSetCache hit/miss counters', () => {
  it('counts hits, misses and read errors per kind and reports the ratio', async () => {
    const store = new Map<string, string>();
    const get = jest.fn(async (key: string) => {
      if (key.includes('boom')) throw new Error('redis down');
      return store.get(key) ?? null;
    });
    const cache = build({ get, set: jest.fn(async (key: string, value: string) => void store.set(key, value)) });

    expect(cache.stats().set.hitRatio).toBeNull();
    expect(await cache.getSet('o', 'm', 1)).toBeNull(); // miss
    await cache.putSet('o', 'm', 1, set);
    expect(await cache.getSet('o', 'm', 1)).toEqual(set); // hit
    expect(await cache.getSet('o', 'm', 1)).toEqual(set); // hit
    expect(await cache.getSet('o', 'm', 2)).toBeNull(); // new version = miss
    expect(await cache.getCatalog('o', 1)).toBeNull(); // catalog miss
    expect(await cache.getCatalog('boom', 1)).toBeNull(); // error counts as a miss

    const stats = cache.stats();
    expect(stats.set).toEqual({ hits: 2, misses: 2, errors: 0, hitRatio: 0.5 });
    expect(stats.catalog).toEqual({ hits: 0, misses: 2, errors: 1, hitRatio: 0 });
    expect(Date.parse(stats.since)).not.toBeNaN();
  });
});
