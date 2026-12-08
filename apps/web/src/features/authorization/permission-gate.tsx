'use client';

import type { ReactNode } from 'react';

import type { PermissionCheck } from './permissions';
import { usePermission } from './use-permission';

type GateProps = Omit<PermissionCheck, 'permission'> & {
  permission: PermissionCheck['permission'];
  /** Rendered when the check fails (default: nothing). Ignored when `children` is a function. */
  fallback?: ReactNode;
  /**
   * Content, or a render function receiving the decision — use it to *disable* instead of hiding
   * (`{(allowed) => <Button disabled={!allowed}>…</Button>}`).
   */
  children: ReactNode | ((allowed: boolean) => ReactNode);
};

/**
 * Shows / hides (or, with a render function, disables) UI by the caller's effective permissions in the
 * current workspace. Presentation only: never a security boundary (Frontend Agent brief; the API returns
 * 403 `PERMISSION_DENIED` for anything the user is not allowed to do).
 */
export function PermissionGate({ permission, mode, resource, fallback = null, children }: GateProps) {
  const allowed = usePermission(permission, { ...(mode ? { mode } : {}), ...(resource ? { resource } : {}) });
  if (typeof children === 'function') return <>{children(allowed)}</>;
  return <>{allowed ? children : fallback}</>;
}
