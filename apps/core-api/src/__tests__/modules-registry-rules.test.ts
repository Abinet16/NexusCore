import { manifestChecksum, validateRegistry } from '../modules/modules-registry/domain/registry-rules.js';
import { satisfiesRange } from '../modules/modules-registry/domain/semver-range.js';
import { fixtureManifest } from './support/module-fixtures.js';

const codes = (r: ReturnType<typeof validateRegistry>) => r.issues.map((i) => `${i.moduleId}:${i.code}`).sort();

describe('registry rules (PLUGIN-ARCHITECTURE §2.1)', () => {
  it('accepts a consistent set', () => {
    const r = validateRegistry([
      fixtureManifest('mod-a'),
      fixtureManifest('mod-b', { dependencies: [{ id: 'mod-a', version: '^1.0.0' }] }),
    ]);
    expect(r.issues).toEqual([]);
    expect(r.valid.map((m) => m.id)).toEqual(['mod-a', 'mod-b']);
  });

  it('rejects duplicate module ids', () => {
    const r = validateRegistry([fixtureManifest('mod-a'), fixtureManifest('mod-a', { name: 'Other' })]);
    expect(codes(r)).toContain('mod-a:DUPLICATE_MODULE');
    expect(r.valid).toEqual([]);
  });

  it('rejects duplicate permission and feature keys across modules, and unknown required features', () => {
    const feature = { key: 'limit.shared', name: 'Shared', type: 'limit' as const };
    const r = validateRegistry([
      fixtureManifest('mod-a', { features: [feature] }),
      fixtureManifest('mod-b', { features: [feature], requiredFeatures: ['module.mod-b', 'flag.nope'] }),
    ]);
    expect(codes(r)).toEqual(
      expect.arrayContaining(['mod-a:DUPLICATE_FEATURE', 'mod-b:DUPLICATE_FEATURE', 'mod-b:UNKNOWN_FEATURE']),
    );
    const owned = validateRegistry([fixtureManifest('mod-a')], {
      storedPermissionOwners: new Map([['mod-a.items.read', 'mod-z']]),
    });
    expect(codes(owned)).toEqual(['mod-a:PERMISSION_OWNED_ELSEWHERE']);
  });

  it('rejects a permission outside the module namespace and reserved namespaces', () => {
    const bad = fixtureManifest('mod-a', {
      permissions: [{ key: 'members.read', description: 'x' }],
      defaultRoleGrants: {},
    });
    expect(codes(validateRegistry([bad]))).toEqual(['mod-a:INVALID_MANIFEST']);
    const reserved = fixtureManifest('billing', { defaultRoleGrants: {}, navigation: [] });
    expect(codes(validateRegistry([reserved]))).toEqual(['billing:INVALID_MANIFEST']);
  });

  it('rejects unknown and unsatisfied dependencies and cascades to dependents', () => {
    const r = validateRegistry([
      fixtureManifest('mod-a', { dependencies: [{ id: 'ghost', version: '^1.0.0' }] }),
      fixtureManifest('mod-b', { dependencies: [{ id: 'mod-c', version: '^2.0.0' }] }),
      fixtureManifest('mod-c'),
      fixtureManifest('mod-d', { dependencies: [{ id: 'mod-a', version: '^1.0.0' }] }),
    ]);
    expect(codes(r)).toEqual(
      ['mod-a:UNKNOWN_DEPENDENCY', 'mod-b:UNSATISFIED_DEPENDENCY', 'mod-d:DEPENDENCY_INVALID'].sort(),
    );
    expect(r.valid.map((m) => m.id)).toEqual(['mod-c']);
  });

  it('detects dependency cycles', () => {
    const r = validateRegistry([
      fixtureManifest('mod-a', { dependencies: [{ id: 'mod-b', version: '*' }] }),
      fixtureManifest('mod-b', { dependencies: [{ id: 'mod-c', version: '*' }] }),
      fixtureManifest('mod-c', { dependencies: [{ id: 'mod-a', version: '*' }] }),
    ]);
    expect(codes(r)).toEqual(['mod-a:DEPENDENCY_CYCLE', 'mod-b:DEPENDENCY_CYCLE', 'mod-c:DEPENDENCY_CYCLE']);
    expect(r.valid).toEqual([]);
  });

  it('rejects a downgrade and same-version content changes; accepts unchanged and upgrades', () => {
    const v1 = fixtureManifest('mod-a');
    const stored = new Map([['mod-a', { latestVersion: '1.2.0', checksums: new Map([['1.2.0', 'abc']]) }]]);
    expect(codes(validateRegistry([v1], { stored }))).toEqual(['mod-a:VERSION_DOWNGRADE']);
    expect(codes(validateRegistry([fixtureManifest('mod-a', { version: '1.2.0' })], { stored }))).toEqual([
      'mod-a:CHECKSUM_MISMATCH',
    ]);
    const same = fixtureManifest('mod-a', { version: '1.2.0' });
    const ok = new Map([
      ['mod-a', { latestVersion: '1.2.0', checksums: new Map([['1.2.0', manifestChecksum(same)]]) }],
    ]);
    expect(validateRegistry([same], { stored: ok }).issues).toEqual([]);
    expect(validateRegistry([fixtureManifest('mod-a', { version: '1.3.0' })], { stored }).issues).toEqual([]);
  });

  it('rejects a manifest requiring a newer core', () => {
    const r = validateRegistry([fixtureManifest('mod-a', { platform: { minVersion: '9.0.0' } })]);
    expect(codes(r)).toEqual(['mod-a:INVALID_MANIFEST']);
  });

  it('checksum is key-order independent', () => {
    const a = fixtureManifest('mod-a');
    const b = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(a).reverse())));
    expect(manifestChecksum(b)).toBe(manifestChecksum(a));
  });
});

describe('satisfiesRange', () => {
  it.each([
    ['1.2.3', '^1.0.0', true],
    ['2.0.0', '^1.0.0', false],
    ['0.2.5', '^0.2.0', true],
    ['0.3.0', '^0.2.0', false],
    ['1.2.9', '~1.2.0', true],
    ['1.3.0', '~1.2.0', false],
    ['1.5.0', '>=1.2.0 <2.0.0', true],
    ['2.1.0', '1.x || 2.x', true],
    ['3.0.0', '1.x || 2.x', false],
    ['1.5.0', '1.2.0 - 1.9.0', true],
    ['9.9.9', '*', true],
    ['1.0.0', '1.0.0', true],
  ])('%s vs %s → %s', (v, range, expected) => expect(satisfiesRange(v, range)).toBe(expected));
});
