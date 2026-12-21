import type { CatalogModule, ModuleInstallation } from '../api';

export const catalogModule = (over: Partial<CatalogModule> = {}): CatalogModule => ({
  key: 'crm',
  name: 'CRM',
  description: 'Customer relationships',
  category: 'operations',
  icon: null,
  author: 'NexusCore',
  version: '1.0.0',
  requiredFeatures: ['module.crm'],
  entitlementStatus: 'entitled',
  features: [{ key: 'module.crm', enabled: true }],
  installation: null,
  installable: true,
  blockedReasons: [],
  ...over,
});

export const installation = (over: Partial<ModuleInstallation> = {}): ModuleInstallation => ({
  moduleKey: 'crm',
  name: 'CRM',
  version: '1.0.0',
  status: 'active',
  installedById: 'u1',
  installedAt: '2026-12-01T00:00:00.000Z',
  activatedAt: '2026-12-01T00:00:00.000Z',
  deactivatedAt: null,
  uninstalledAt: null,
  failureReason: null,
  ...over,
});

export const configSchema = {
  type: 'object' as const,
  required: ['title'],
  properties: {
    title: { type: 'string', title: 'Display title', minLength: 3, maxLength: 20 },
    pageSize: { type: 'integer', minimum: 5, maximum: 100, default: 20 },
    notify: { type: 'boolean', default: true },
    mode: { type: 'string', enum: ['basic', 'advanced'] },
    labels: { type: 'array', items: { type: 'string' } },
    extra: { type: 'object' },
  },
};
