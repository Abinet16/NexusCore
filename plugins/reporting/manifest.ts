import { defineManifest } from '@nexuscore/plugin-sdk';

import { MODULE_KEY, RA_PERMISSIONS, WEEK_STARTS } from './shared/constants.js';

export { MODULE_KEY, RA_PERMISSIONS };

/**
 * Reporting & Analytics (PLUGIN-ARCHITECTURE §11.2). `module.reporting-analytics` and `flag.advanced_reporting` are core
 * catalog features (billing seed), so none is re-declared in `features`. Independent of project-management by design.
 */
export default defineManifest({
  manifestVersion: 1,
  id: MODULE_KEY,
  name: 'Reporting & Analytics',
  version: '1.0.0',
  description: 'Organization dashboards: member growth, activity and plan usage, saved reports and CSV export.',
  author: 'NexusCore',
  category: 'analytics',
  icon: 'chart',
  platform: { minVersion: '0.1.0' },
  dependencies: [],
  permissions: [
    { key: RA_PERMISSIONS.DASHBOARDS_READ, description: 'View dashboards and saved reports', group: 'Dashboards' },
    { key: RA_PERMISSIONS.DASHBOARDS_MANAGE, description: 'Create and delete saved reports', group: 'Dashboards' },
    { key: RA_PERMISSIONS.EXPORTS_CREATE, description: 'Export reports as CSV', group: 'Exports' },
  ],
  defaultRoleGrants: {
    admin: Object.values(RA_PERMISSIONS),
    member: [RA_PERMISSIONS.DASHBOARDS_READ],
  },
  navigation: [
    {
      key: 'dashboards',
      label: 'Reports',
      path: '/dashboards',
      icon: 'chart',
      order: 20,
      requiredPermissions: [RA_PERMISSIONS.DASHBOARDS_READ],
    },
  ],
  requiredFeatures: ['module.reporting-analytics'],
  configurationSchema: {
    type: 'object',
    properties: {
      defaultDateRangeDays: {
        type: 'integer',
        title: 'Default date range (days)',
        description:
          'Window of the overview when none is chosen. Ranges over 30 days need the advanced reporting feature.',
        minimum: 7,
        maximum: 365,
        default: 30,
      },
      weekStartsOn: { type: 'string', title: 'Week starts on', enum: [...WEEK_STARTS], default: 'monday' },
    },
    additionalProperties: false,
  },
  defaultConfiguration: { defaultDateRangeDays: 30, weekStartsOn: 'monday' },
  uninstall: { dataRetentionDays: 30 },
});
