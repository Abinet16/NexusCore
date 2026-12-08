'use client';

import { useWorkspace } from '../workspace/workspace-context';
import { checkPermission, type PermissionCheck } from './permissions';

/**
 * `true` when the caller's effective permissions (workspace context) satisfy the check. UX only — hide or
 * disable actions; the backend enforces every permission. Outside a workspace it is always `false`.
 */
export function usePermission(
  permission: PermissionCheck['permission'],
  options: Omit<PermissionCheck, 'permission'> = {},
): boolean {
  const workspace = useWorkspace({ optional: true });
  return checkPermission(workspace?.context, { permission, ...options });
}
