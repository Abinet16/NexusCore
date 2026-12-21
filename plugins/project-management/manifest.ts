import { defineManifest } from '@nexuscore/plugin-sdk';

import { MODULE_KEY, PM_EVENTS, PM_PERMISSIONS, PM_RESOURCE_PROJECT } from './shared/constants.js';

export { MODULE_KEY, PM_EVENTS, PM_PERMISSIONS, PM_RESOURCE_PROJECT };

/**
 * Project Management (PLUGIN-ARCHITECTURE §11.1). `limit.projects` is a core catalog feature (billing seed), so it is not
 * re-declared in `features`; plans already carry `module.project-management` and `limit.projects` entitlements.
 */
export default defineManifest({
  manifestVersion: 1,
  id: MODULE_KEY,
  name: 'Project Management',
  version: '1.0.0',
  description: 'Plan work with projects and tasks: assign tasks to members and track status.',
  author: 'NexusCore',
  category: 'productivity',
  icon: 'project',
  platform: { minVersion: '0.1.0' },
  dependencies: [],
  permissions: [
    { key: PM_PERMISSIONS.PROJECTS_READ, description: 'View projects', group: 'Projects' },
    { key: PM_PERMISSIONS.PROJECTS_CREATE, description: 'Create projects', group: 'Projects' },
    {
      key: PM_PERMISSIONS.PROJECTS_UPDATE,
      description: 'Edit, archive and restore projects',
      group: 'Projects',
      scopableResourceTypes: [PM_RESOURCE_PROJECT],
    },
    {
      key: PM_PERMISSIONS.PROJECTS_DELETE,
      description: 'Delete projects and their tasks',
      group: 'Projects',
      scopableResourceTypes: [PM_RESOURCE_PROJECT],
    },
    { key: PM_PERMISSIONS.TASKS_READ, description: 'View tasks', group: 'Tasks' },
    {
      key: PM_PERMISSIONS.TASKS_MANAGE,
      description: 'Create, update, assign and delete tasks',
      group: 'Tasks',
      scopableResourceTypes: [PM_RESOURCE_PROJECT],
    },
  ],
  defaultRoleGrants: {
    admin: Object.values(PM_PERMISSIONS),
    member: [PM_PERMISSIONS.PROJECTS_READ, PM_PERMISSIONS.TASKS_READ, PM_PERMISSIONS.TASKS_MANAGE],
  },
  navigation: [
    {
      key: 'projects',
      label: 'Projects',
      path: '/projects',
      icon: 'project',
      order: 10,
      requiredPermissions: [PM_PERMISSIONS.PROJECTS_READ],
    },
  ],
  requiredFeatures: ['module.project-management'],
  configurationSchema: {
    type: 'object',
    properties: {
      defaultTaskStatuses: {
        type: 'array',
        title: 'Task statuses',
        description: 'Ordered statuses of a task; the first is the default, the last marks a task as completed.',
        items: { type: 'string', minLength: 1, maxLength: 40 },
        default: ['todo', 'in_progress', 'done'],
      },
      allowGuestComments: { type: 'boolean', title: 'Allow guest comments', default: false },
    },
    additionalProperties: false,
  },
  defaultConfiguration: { defaultTaskStatuses: ['todo', 'in_progress', 'done'], allowGuestComments: false },
  resourceTypes: [{ type: PM_RESOURCE_PROJECT, description: 'A project (scope for project-level roles)' }],
  events: { emits: [PM_EVENTS.TASK_COMPLETED] },
  uninstall: { dataRetentionDays: 30 },
});
