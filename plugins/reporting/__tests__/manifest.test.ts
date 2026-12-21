import { validateManifest } from '@nexuscore/plugin-sdk';

import manifest, { RA_PERMISSIONS } from '../manifest';

describe('reporting-analytics manifest', () => {
  it('passes the SDK validation', () => {
    expect(validateManifest(manifest, { coreVersion: '0.1.0' })).toMatchObject({ ok: true });
  });

  it('is the documented module (PLUGIN-ARCHITECTURE §11.2) and is independent of project-management', () => {
    expect(manifest).toMatchObject({
      id: 'reporting-analytics',
      version: '1.0.0',
      requiredFeatures: ['module.reporting-analytics'],
      dependencies: [],
    });
    expect(manifest.features).toBeUndefined(); // module.* / flag.advanced_reporting are core catalog features
    expect(manifest.permissions.map((p) => p.key).sort()).toEqual(Object.values(RA_PERMISSIONS).sort());
    expect(
      manifest.permissions.every((p) => p.key.split('.').length === 3 && p.key.startsWith('reporting-analytics.')),
    ).toBe(true);
    expect(manifest.navigation).toEqual([
      expect.objectContaining({ path: '/dashboards', requiredPermissions: [RA_PERMISSIONS.DASHBOARDS_READ] }),
    ]);
  });

  it('default role grants: admin everything, member dashboards.read only', () => {
    expect(manifest.defaultRoleGrants?.admin).toEqual(expect.arrayContaining(Object.values(RA_PERMISSIONS)));
    expect(manifest.defaultRoleGrants?.member).toEqual([RA_PERMISSIONS.DASHBOARDS_READ]);
  });

  it('default configuration', () => {
    expect(manifest.defaultConfiguration).toEqual({ defaultDateRangeDays: 30, weekStartsOn: 'monday' });
  });
});
