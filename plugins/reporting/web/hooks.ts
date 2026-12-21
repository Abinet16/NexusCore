import { RA_PERMISSIONS } from '../shared/constants';

export const modulePath = (orgSlug: string, moduleKey: string, path = '') =>
  `/o/${encodeURIComponent(orgSlug)}/m/${moduleKey}${path}`;

/** UX-only permission helper over the caller's effective permissions handed in by the host. */
export const permissionChecker = (permissions: readonly string[] | undefined) => {
  const held = new Set(permissions ?? []);
  return {
    canManageReports: held.has(RA_PERMISSIONS.DASHBOARDS_MANAGE),
    canExport: held.has(RA_PERMISSIONS.EXPORTS_CREATE),
    canViewBilling: held.has('billing.read'),
  };
};
