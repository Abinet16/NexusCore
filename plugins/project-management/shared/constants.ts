/** Constants shared by manifest, server and web (dependency-free so the web bundle does not pull in the manifest validator). */
export const MODULE_KEY = 'project-management';
export const PM_RESOURCE_PROJECT = 'project-management.project';

export const PM_PERMISSIONS = {
  PROJECTS_READ: 'project-management.projects.read',
  PROJECTS_CREATE: 'project-management.projects.create',
  PROJECTS_UPDATE: 'project-management.projects.update',
  PROJECTS_DELETE: 'project-management.projects.delete',
  TASKS_READ: 'project-management.tasks.read',
  TASKS_MANAGE: 'project-management.tasks.manage',
} as const;

/** Domain events this module emits through PLUGIN_EVENTS (outbox). */
export const PM_EVENTS = { TASK_COMPLETED: 'project-management.task_completed' } as const;
