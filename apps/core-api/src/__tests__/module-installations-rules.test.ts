import {
  applyDefaults,
  activeDependents,
  canTransition,
  type InstalledRef,
  unmetDependencies,
  validateConfiguration,
} from '../modules/module-installations/domain/installation-rules.js';

const ref = (
  key: string,
  status: string,
  version = '1.0.0',
  deps: { id: string; version: string }[] = [],
): InstalledRef => ({ key, status, version, dependencies: deps });

describe('installation state machine (PLUGIN-ARCHITECTURE §4)', () => {
  it.each([
    ['installing', 'active', true],
    ['installing', 'failed', true],
    ['failed', 'installing', true],
    ['failed', 'uninstalled', true],
    ['active', 'inactive', true],
    ['inactive', 'active', true],
    ['active', 'uninstalling', true],
    ['inactive', 'uninstalling', true],
    ['uninstalling', 'uninstalled', true],
    ['uninstalled', 'installing', true],
    ['active', 'installing', false],
    ['installing', 'inactive', false],
    ['uninstalled', 'active', false],
    ['uninstalling', 'active', false],
    ['failed', 'active', false],
  ] as const)('%s → %s: %s', (from, to, ok) => {
    expect(canTransition(from, to)).toBe(ok);
  });
});

describe('dependency checks', () => {
  const installed = new Map(
    [ref('a', 'ACTIVE', '1.2.0'), ref('b', 'INACTIVE'), ref('c', 'ACTIVE', '2.0.0')].map((r) => [r.key, r]),
  );
  it('requires dependencies ACTIVE and in range', () => {
    const deps = [
      { id: 'a', version: '^1.0.0' },
      { id: 'b', version: '^1.0.0' },
      { id: 'c', version: '^1.0.0' },
      { id: 'd', version: '*' },
    ];
    expect(unmetDependencies({ dependencies: deps }, installed).map((u) => u.module)).toEqual(['b', 'c', 'd']);
    expect(unmetDependencies({ dependencies: [{ id: 'a', version: '^1.0.0' }] }, installed)).toEqual([]);
  });
  it('lists only ACTIVE dependents', () => {
    const all = [
      ref('a', 'ACTIVE'),
      ref('x', 'ACTIVE', '1.0.0', [{ id: 'a', version: '*' }]),
      ref('y', 'INACTIVE', '1.0.0', [{ id: 'a', version: '*' }]),
    ];
    expect(activeDependents('a', all)).toEqual(['x']);
  });
});

describe('configuration validation', () => {
  const schema = {
    type: 'object',
    required: ['region'],
    additionalProperties: false,
    properties: {
      region: { type: 'string', enum: ['eu', 'us'] },
      retries: { type: 'integer', minimum: 0, maximum: 5, default: 3 },
      label: { type: 'string', minLength: 2 },
      tags: { type: 'array', items: { type: 'string' } },
    },
  };
  it('accepts valid values and applies defaults', () => {
    const values = applyDefaults(schema, { region: 'eu' }, { label: 'ok' });
    expect(values).toEqual({ retries: 3, region: 'eu', label: 'ok' });
    expect(validateConfiguration(schema, values)).toEqual([]);
  });
  it('reports structural violations with field paths', () => {
    const issues = validateConfiguration(schema, { region: 'asia', retries: 9, label: 'x', tags: [1], extra: true });
    expect(issues.map((i) => `${i.field}:${i.code}`).sort()).toEqual([
      'extra:additionalProperties',
      'label:minLength',
      'region:enum',
      'retries:maximum',
      'tags[0]:type',
    ]);
    expect(validateConfiguration(schema, {}).map((i) => i.code)).toEqual(['required']);
    expect(validateConfiguration(schema, [] as never)[0]?.code).toBe('type');
  });
  it('no schema accepts any object', () => {
    expect(validateConfiguration(undefined, { a: 1 })).toEqual([]);
  });
});
