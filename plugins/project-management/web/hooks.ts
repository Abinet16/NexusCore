import { PM_PERMISSIONS } from '../shared/constants';

export const modulePath = (orgSlug: string, moduleKey: string, path = '') =>
  `/o/${encodeURIComponent(orgSlug)}/m/${moduleKey}${path}`;

/** UX-only permission helper over the caller's effective permissions handed in by the host. */
export const permissionChecker = (permissions: readonly string[] | undefined) => {
  const held = new Set(permissions ?? []);
  return {
    canCreateProject: held.has(PM_PERMISSIONS.PROJECTS_CREATE),
    canUpdateProject: held.has(PM_PERMISSIONS.PROJECTS_UPDATE),
    canDeleteProject: held.has(PM_PERMISSIONS.PROJECTS_DELETE),
    canManageTasks: held.has(PM_PERMISSIONS.TASKS_MANAGE),
    canListMembers: held.has('members.read'),
  };
};
