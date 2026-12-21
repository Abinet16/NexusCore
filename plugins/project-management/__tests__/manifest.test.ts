import { validateManifest } from '@nexuscore/plugin-sdk';

import manifest, { PM_EVENTS, PM_PERMISSIONS } from '../manifest';

describe('project-management manifest', () => {
  it('passes the SDK validation', () => {
    const result = validateManifest(manifest, { coreVersion: '0.1.0' });
    expect(result).toMatchObject({ ok: true });
  });

  it('is the documented module (PLUGIN-ARCHITECTURE §11.1)', () => {
    expect(manifest).toMatchObject({
      id: 'project-management',
      version: '1.0.0',
      requiredFeatures: ['module.project-management'],
    });
    expect(manifest.permissions.map((p) => p.key).sort()).toEqual(Object.values(PM_PERMISSIONS).sort());
    expect(
      manifest.permissions.every((p) => p.key.split('.').length === 3 && p.key.startsWith('project-management.')),
    ).toBe(true);
    expect(manifest.events?.emits).toEqual([PM_EVENTS.TASK_COMPLETED]);
    expect(manifest.navigation).toEqual([
      expect.objectContaining({ path: '/projects', requiredPermissions: [PM_PERMISSIONS.PROJECTS_READ] }),
    ]);
  });

  it('default role grants: admin everything, member read + task management only', () => {
    expect(manifest.defaultRoleGrants?.admin).toEqual(expect.arrayContaining(Object.values(PM_PERMISSIONS)));
    expect(manifest.defaultRoleGrants?.member).toEqual([
      PM_PERMISSIONS.PROJECTS_READ,
      PM_PERMISSIONS.TASKS_READ,
      PM_PERMISSIONS.TASKS_MANAGE,
    ]);
  });

  it('configuration defaults', () => {
    expect(manifest.defaultConfiguration).toEqual({
      defaultTaskStatuses: ['todo', 'in_progress', 'done'],
      allowGuestComments: false,
    });
  });
});
