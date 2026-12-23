import { fixtureServerModule } from './support/module-fixtures.js';
import {
  assertModuleRoutesDeclarePermissions,
  moduleRouteProblems,
} from '../modules/module-host/domain/route-check.js';
import { composeModuleNavigation } from '../modules/module-host/domain/navigation.js';
import { fixtureManifest } from './support/module-fixtures.js';

describe('module route check', () => {
  it('accepts a module whose routes declare its permissions', () => {
    expect(() => assertModuleRoutesDeclarePermissions([fixtureServerModule('okay-mod')])).not.toThrow();
  });
  it('rejects a route without permission metadata', () => {
    const bad = fixtureServerModule('bad-mod', { undeclared: true });
    expect(moduleRouteProblems(bad)).toEqual([expect.stringContaining('GET /m/bad-mod/items/open')]);
    expect(() => assertModuleRoutesDeclarePermissions([bad])).toThrow(/no @RequirePermissions/);
  });
});

describe('composeModuleNavigation', () => {
  it('filters by permission/feature and orders by manifest order', () => {
    const m = fixtureManifest('nav-mod', {
      navigation: [
        { key: 'b', label: 'B', path: '/b', order: 2 },
        { key: 'a', label: 'A', path: '/a', order: 1 },
        { key: 'x', label: 'X', path: '/x', requiredPermissions: ['nav-mod.secret'] },
      ],
    });
    const nav = composeModuleNavigation([m], new Set(), null);
    expect(nav.map((n) => n.key)).toEqual(['nav-mod:a', 'nav-mod:b']);
    expect(nav[0]!.path).toBe('/m/nav-mod/a');
  });
});
