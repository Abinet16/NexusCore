/** Test-only manifest fixtures (demo modules are Phase 10; BUNDLED_MODULE_MANIFESTS stays empty). */
import type { ModuleManifest } from '@nexuscore/contracts';

export function fixtureManifest(id: string, overrides: Partial<ModuleManifest> = {}): ModuleManifest {
  return {
    manifestVersion: 1,
    id,
    name: `Fixture ${id}`,
    version: '1.0.0',
    description: `Fixture module ${id}`,
    author: 'NexusCore tests',
    category: 'other',
    platform: { minVersion: '0.1.0' },
    dependencies: [],
    permissions: [
      { key: `${id}.items.read`, description: 'Read items', group: 'Items' },
      { key: `${id}.items.write`, description: 'Write items', group: 'Items' },
    ],
    defaultRoleGrants: { admin: [`${id}.items.read`, `${id}.items.write`], member: [`${id}.items.read`] },
    navigation: [{ key: 'items', label: 'Items', path: '/items', requiredPermissions: [`${id}.items.read`] }],
    requiredFeatures: [`module.${id}`],
    uninstall: { dataRetentionDays: 30 },
    ...overrides,
  };
}
