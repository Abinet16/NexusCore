import { defineManifest, validateManifest, ManifestValidationError, isSemverRange } from '../index.js';
import type { ModuleManifest } from '../index.js';
import { defineServerModule, PLUGIN_AUDIT, MODULE_AUDIT, MODULE_CONTEXT } from '../server.js';
import { defineWebModule } from '../web.js';

const base = (): ModuleManifest => ({
  manifestVersion: 1,
  id: 'project-management',
  name: 'Project Management',
  version: '1.0.0',
  description: 'Projects and tasks',
  author: 'NexusCore',
  category: 'productivity',
  platform: { minVersion: '0.1.0' },
  dependencies: [{ id: 'other-mod', version: '^1.0.0' }],
  permissions: [
    {
      key: 'project-management.projects.read',
      description: 'Read',
      scopableResourceTypes: ['project-management.project'],
    },
    { key: 'project-management.projects.create', description: 'Create' },
  ],
  defaultRoleGrants: { admin: ['project-management.projects.read'], member: ['members.read'] },
  navigation: [
    {
      key: 'projects',
      label: 'Projects',
      path: '/projects',
      requiredPermissions: ['project-management.projects.read'],
    },
  ],
  requiredFeatures: ['module.project-management'],
  features: [{ key: 'limit.projects', name: 'Projects', type: 'limit', unit: 'projects' }],
  configurationSchema: { type: 'object', properties: { allowGuestComments: { type: 'boolean' } }, required: [] },
  defaultConfiguration: { allowGuestComments: false },
  resourceTypes: [{ type: 'project-management.project', description: 'Project' }],
  events: { emits: ['project-management.task_completed'] },
  uninstall: { dataRetentionDays: 30 },
});

const errorsOf = (m: unknown, o?: { coreVersion?: string }) =>
  validateManifest(m, o).errors.map((e) => `${e.path}: ${e.message}`);
const mutate = (fn: (m: ModuleManifest) => void) => {
  const m = base();
  fn(m);
  return m;
};

describe('validateManifest', () => {
  it('accepts a valid manifest', () => {
    const r = validateManifest(base());
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it.each([
    ['id format', (m: ModuleManifest) => void (m.id = 'Bad_Id'), 'id:'],
    ['semver version', (m: ModuleManifest) => void (m.version = '1.0'), 'version:'],
    ['minVersion semver', (m: ModuleManifest) => void (m.platform.minVersion = 'latest'), 'platform.minVersion:'],
    [
      'dependency range',
      (m: ModuleManifest) => void (m.dependencies[0]!.version = 'not a range!'),
      'dependencies.0.version:',
    ],
    [
      'permission namespace',
      (m: ModuleManifest) => void (m.permissions[0]!.key = 'billing.read'),
      'permissions.0.key: permission key "billing.read" must start with',
    ],
    [
      'permission shape',
      (m: ModuleManifest) => void (m.permissions[0]!.key = 'project-management.read'),
      'permissions.0.key:',
    ],
    [
      'duplicate permission',
      (m: ModuleManifest) => void (m.permissions[1]!.key = m.permissions[0]!.key),
      'duplicate permission key',
    ],
    [
      'unknown scopable type',
      (m: ModuleManifest) => void (m.permissions[1]!.scopableResourceTypes = ['x.y']),
      'unknown resource type',
    ],
    [
      'bad grant',
      (m: ModuleManifest) => void (m.defaultRoleGrants = { admin: ['other.thing.read'] }),
      'defaultRoleGrants.admin.0',
    ],
    [
      'nav permission',
      (m: ModuleManifest) => void (m.navigation[0]!.requiredPermissions = ['zzz.a.b']),
      'navigation.0.requiredPermissions.0',
    ],
    [
      'duplicate nav key',
      (m: ModuleManifest) => void m.navigation.push({ ...m.navigation[0]! }),
      'duplicate navigation key',
    ],
    ['nav path', (m: ModuleManifest) => void (m.navigation[0]!.path = 'projects'), 'navigation.0.path'],
    [
      'missing module feature',
      (m: ModuleManifest) => void (m.requiredFeatures = []),
      'must include "module.project-management"',
    ],
    ['feature key', (m: ModuleManifest) => void (m.features![0]!.key = 'projects'), 'features.0.key'],
    ['feature type/prefix', (m: ModuleManifest) => void (m.features![0]!.type = 'boolean'), 'features.0.type'],
    [
      'metered needs reset',
      (m: ModuleManifest) => void (m.features = [{ key: 'meter.x', name: 'X', type: 'metered' }]),
      'resetPeriod',
    ],
    [
      'self dependency',
      (m: ModuleManifest) => void (m.dependencies = [{ id: 'project-management', version: '^1' }]),
      'cannot depend on itself',
    ],
    ['emit namespace', (m: ModuleManifest) => void (m.events = { emits: ['other.thing'] }), 'events.emits.0'],
    [
      'settings required undeclared',
      (m: ModuleManifest) => void (m.configurationSchema = { type: 'object', properties: {}, required: ['a'] }),
      'configurationSchema.required.0',
    ],
    [
      'settings not object',
      (m: ModuleManifest) => void (m.configurationSchema = { type: 'object', properties: [] }),
      'configurationSchema.properties',
    ],
    [
      'default not in schema',
      (m: ModuleManifest) => void (m.defaultConfiguration = { nope: 1 }),
      'defaultConfiguration.nope',
    ],
    ['retention', (m: ModuleManifest) => void (m.uninstall.dataRetentionDays = -1), 'uninstall.dataRetentionDays'],
    [
      'manifestVersion',
      (m: ModuleManifest) => void ((m as unknown as { manifestVersion: number }).manifestVersion = 2),
      'manifestVersion',
    ],
  ])('rejects invalid %s', (_n, fn, expected) => {
    const errs = errorsOf(mutate(fn));
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.some((e) => e.includes(expected))).toBe(true);
  });

  it('rejects reserved module id', () => {
    const m = mutate((x) => {
      x.id = 'billing';
      x.permissions = [];
      delete x.defaultRoleGrants;
      x.navigation = [];
      x.requiredFeatures = ['module.billing'];
      x.resourceTypes = [];
      delete x.events;
      delete x.defaultConfiguration;
      delete x.configurationSchema;
      x.features = [];
    });
    expect(validateManifest(m).ok).toBe(true); // no permissions -> reserved check only triggers per permission
    const m2 = mutate((x) => {
      x.id = 'billing';
      x.permissions = [{ key: 'billing.invoices.read', description: 'x' }];
    });
    expect(errorsOf(m2).some((e) => e.includes('reserved core permission namespace'))).toBe(true);
  });

  it('checks platform.minVersion against the running core version', () => {
    expect(validateManifest(base(), { coreVersion: '0.1.0' }).ok).toBe(true);
    expect(errorsOf(base(), { coreVersion: '0.0.9' })[0]).toContain('requires core >= 0.1.0');
  });

  it('reports non-objects', () => {
    expect(validateManifest(null).ok).toBe(false);
  });

  it('isSemverRange', () => {
    for (const r of ['^1.0.0', '~1.2', '>=1.0.0 <2.0.0', '1.x', '*', '1.0.0 || 2.0.0'])
      expect(isSemverRange(r)).toBe(true);
    for (const r of ['', 'abc', '^']) expect(isSemverRange(r)).toBe(false);
  });
});

describe('define* helpers', () => {
  class FooModule {}

  it('defineManifest returns a frozen valid manifest and throws on invalid', () => {
    expect(Object.isFrozen(defineManifest(base()))).toBe(true);
    expect(() => defineManifest(mutate((m) => void (m.version = 'x')))).toThrow(ManifestValidationError);
  });

  it('defineServerModule enforces lifecycle/hook agreement', () => {
    const manifest = defineManifest(mutate((m) => void (m.lifecycle = { onInstall: true })));
    const onInstall = async () => {};
    expect(defineServerModule({ manifest, nestModule: FooModule, hooks: { onInstall } }).nestModule).toBe(FooModule);
    expect(() => defineServerModule({ manifest, nestModule: FooModule })).toThrow(/hooks.onInstall is missing/);
    expect(() =>
      defineServerModule({ manifest, nestModule: FooModule, hooks: { onInstall, onActivate: async () => {} } }),
    ).toThrow(/onActivate/);
    expect(() =>
      defineServerModule({
        manifest,
        nestModule: FooModule,
        hooks: { onInstall },
        eventHandlers: { 'a.b': async () => {} },
      }),
    ).toThrow(/subscribes/);
  });

  it('exposes distinct symbol tokens', () => {
    expect(typeof PLUGIN_AUDIT).toBe('symbol');
    expect(MODULE_AUDIT).toBe(PLUGIN_AUDIT);
    expect(MODULE_CONTEXT).not.toBe(PLUGIN_AUDIT);
  });

  it('defineWebModule validates routes and nav', () => {
    const page = () => null;
    const ok = defineWebModule({
      key: 'pm',
      routes: [
        { path: '/projects', component: page },
        { path: '/projects/:projectId', component: async () => ({ default: page }) },
      ],
      nav: [{ key: 'p', label: 'Projects', path: '/projects' }],
    });
    expect(ok.routes).toHaveLength(2);
    expect(() => defineWebModule({ key: 'pm', routes: [{ path: 'bad', component: page }] })).toThrow(/invalid route/);
    expect(() =>
      defineWebModule({
        key: 'pm',
        routes: [
          { path: '/a', component: page },
          { path: '/a', component: page },
        ],
      }),
    ).toThrow(/duplicate/);
    expect(() => defineWebModule({ key: 'pm', routes: [], nav: [{ key: 'x', label: 'X', path: '/x' }] })).toThrow(
      /undeclared route/,
    );
  });
});
