'use client';

import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import { Menu, type MenuProps } from 'antd';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { checkPermission, type PermissionCheck } from '../authorization/permissions';
import { workspacePath } from '../session/post-login';
import { useWorkspace } from './workspace-context';

interface NavEntry {
  key: string;
  label: string;
  /** Path below `/o/:slug` ('' = overview). */
  path: string;
  requires?: PermissionCheck;
}

/**
 * Core workspace entries (P4-8). The full navigation — core + installed modules + organization
 * configuration — is generated in Phase 9; entries are hidden when the caller lacks the permission
 * (UX only — the pages themselves and the API check again).
 */
export const WORKSPACE_NAV: readonly NavEntry[] = [
  { key: 'overview', label: 'Overview', path: '' },
  { key: 'members', label: 'Members', path: '/members', requires: { permission: CORE_PERMISSIONS.MEMBERS_READ } },
  {
    key: 'invitations',
    label: 'Invitations',
    path: '/invitations',
    requires: { permission: CORE_PERMISSIONS.MEMBERS_READ },
  },
  { key: 'roles', label: 'Roles & permissions', path: '/roles', requires: { permission: CORE_PERMISSIONS.ROLES_READ } },
  { key: 'billing', label: 'Billing', path: '/billing', requires: { permission: CORE_PERMISSIONS.BILLING_READ } },
  { key: 'audit-logs', label: 'Audit log', path: '/audit-logs', requires: { permission: CORE_PERMISSIONS.AUDIT_READ } },
  { key: 'settings', label: 'Settings', path: '/settings', requires: { permission: CORE_PERMISSIONS.SETTINGS_READ } },
];

export function WorkspaceNav() {
  const pathname = usePathname();
  const { organization, context } = useWorkspace();
  const base = workspacePath(organization.slug);

  const visible = WORKSPACE_NAV.filter((entry) => !entry.requires || checkPermission(context, entry.requires));
  const selected =
    [...visible]
      .reverse()
      .find((entry) => (entry.path ? pathname.startsWith(`${base}${entry.path}`) : pathname === base))?.key ??
    'overview';

  const items: MenuProps['items'] = visible.map((entry) => ({
    key: entry.key,
    label: (
      <Link href={`${base}${entry.path}`} aria-current={selected === entry.key ? 'page' : undefined}>
        {entry.label}
      </Link>
    ),
  }));

  return <Menu mode="inline" selectedKeys={[selected]} items={items} className="!border-e-0" />;
}
