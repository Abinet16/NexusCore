'use client';

import { Result } from 'antd';
import type { ReactNode } from 'react';

import type { PermissionCheck } from './permissions';
import { usePermission } from './use-permission';

/**
 * Page-level gate: renders a 403 result instead of the page (and before any query of it runs) when the
 * caller lacks the permission. UX only — the API answers 403 `PERMISSION_DENIED` regardless.
 */
export function RequirePermission({
  permission,
  mode,
  children,
}: {
  permission: PermissionCheck['permission'];
  mode?: PermissionCheck['mode'];
  children: ReactNode;
}) {
  const allowed = usePermission(permission, mode ? { mode } : {});
  if (allowed) return <>{children}</>;
  return (
    <Result
      status="403"
      title="No access"
      subTitle="You do not have permission to view this page. Ask an administrator of this organization for access."
    />
  );
}
