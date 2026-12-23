import type { ModuleManifest } from '@nexuscore/contracts';

import { type ExistingFeature, planFeatureSync } from '../modules/catalog/domain/feature-catalog-plan.js';

const manifest = (over: Partial<ModuleManifest> = {}): ModuleManifest => ({
  manifestVersion: 1,
  id: 'demo-mod',
  name: 'Demo',
  version: '1.0.0',
  description: 'Demo module',
  author: 't',
  category: 'other',
  platform: { minVersion: '0.1.0' },
  dependencies: [],
  permissions: [],
  navigation: [],
  requiredFeatures: ['module.demo-mod'],
  features: [
    { key: 'limit.demo_items', name: 'Demo items', type: 'limit', unit: 'items' },
    { key: 'meter.demo_calls', name: 'Demo calls', type: 'metered', resetPeriod: 'calendar_month' },
  ],
  uninstall: { dataRetentionDays: 30 },
  ...over,
});

const row = (o: Partial<ExistingFeature> & { key: string }): ExistingFeature => ({
  name: 'x',
  description: null,
  type: 'BOOLEAN',
  unit: null,
  resetPeriod: null,
  moduleKey: null,
  ...o,
});

describe('planFeatureSync', () => {
  it('creates module.<id> and declared features', () => {
    const p = planFeatureSync([manifest()], []);
    expect(p.create.map((f) => f.key)).toEqual(['module.demo-mod', 'limit.demo_items', 'meter.demo_calls']);
    expect(p.create[2]).toMatchObject({ type: 'METERED', resetPeriod: 'CALENDAR_MONTH', moduleKey: 'demo-mod' });
    expect(p.update).toEqual([]);
  });

  it('is a no-op for an up-to-date catalog and plans no deletes', () => {
    const first = planFeatureSync([manifest()], []);
    const existing = first.create.map((f) => row({ ...f }));
    const stale = row({ key: 'limit.old', moduleKey: 'demo-mod' });
    const p = planFeatureSync([manifest()], [...existing, stale]);
    expect(p.create).toEqual([]);
    expect(p.update).toEqual([]);
    expect(p.unchanged).toHaveLength(3);
  });

  it('updates drifted owned rows', () => {
    const p = planFeatureSync([manifest()], [row({ key: 'module.demo-mod', name: 'Old', moduleKey: 'demo-mod' })]);
    expect(p.update.map((f) => f.key)).toEqual(['module.demo-mod']);
  });

  it('never touches features owned by core or another module, and reports conflicts', () => {
    const m = manifest({
      features: [
        { key: 'limit.members', name: 'Hijack', type: 'limit' },
        { key: 'bad.key', name: 'B', type: 'boolean' },
      ],
    });
    const p = planFeatureSync([m], [row({ key: 'limit.members', type: 'LIMIT' })]);
    expect(p.update).toEqual([]);
    expect(p.conflicts.map((c) => c.key).sort()).toEqual(['bad.key', 'limit.members']);
  });

  it('returns an empty plan for no manifests', () => {
    expect(planFeatureSync([], [row({ key: 'limit.members' })])).toEqual({
      create: [],
      update: [],
      unchanged: [],
      conflicts: [],
    });
  });
});
