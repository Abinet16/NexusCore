'use client';

import { CORE_PERMISSIONS, type NavigationItem } from '@nexuscore/contracts';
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
  { key: 'modules', label: 'Marketplace', path: '/modules', requires: { permission: CORE_PERMISSIONS.MODULES_READ } },
  {
    key: 'installed-modules',
    label: 'Installed modules',
    path: '/modules/installed',
    requires: { permission: CORE_PERMISSIONS.MODULES_READ },
  },
  { key: 'billing', label: 'Billing', path: '/billing', requires: { permission: CORE_PERMISSIONS.BILLING_READ } },
  { key: 'audit-logs', label: 'Audit log', path: '/audit-logs', requires: { permission: CORE_PERMISSIONS.AUDIT_READ } },
  { key: 'settings', label: 'Settings', path: '/settings', requires: { permission: CORE_PERMISSIONS.SETTINGS_READ } },
];

/** Longest-prefix match of the current path among (nested) module nav items. */
function selectedModuleKey(items: readonly NavigationItem[], pathname: string, base: string): string | null {
  let best: { key: string; length: number } | null = null;
  const visit = (list: readonly NavigationItem[]) => {
    for (const item of list) {
      const full = `${base}${item.path}`;
      if ((pathname === full || pathname.startsWith(`${full}/`)) && (!best || full.length > best.length))
        best = { key: item.key, length: full.length };
      if (item.children) visit(item.children);
    }
  };
  visit(items);
  return (best as { key: string } | null)?.key ?? null;
}

/**
 * Sider navigation: core entries (permission-gated) followed by the active modules' items from
 * `GET /context` (already filtered by permission/feature and ordered server-side, paths relative to
 * `/o/:slug`). UX only — module routes are enforced by the API.
 */
export function WorkspaceNav() {
  const pathname = usePathname();
  const { organization, context } = useWorkspace();
  const base = workspacePath(organization.slug);

  const visible = WORKSPACE_NAV.filter((entry) => !entry.requires || checkPermission(context, entry.requires));
  const moduleKey = selectedModuleKey(context.navigation, pathname, base);
  const coreKey =
    [...visible]
      .reverse()
      .find((entry) => (entry.path ? pathname.startsWith(`${base}${entry.path}`) : pathname === base))?.key ??
    'overview';
  const selected = moduleKey ?? coreKey;

  const link = (key: string, label: string, href: string) => (
    <Link href={href} aria-current={selected === key ? 'page' : undefined}>
      {label}
    </Link>
  );
  const moduleItems = (list: readonly NavigationItem[]): NonNullable<MenuProps['items']> =>
    list.map((item) => ({
      key: item.key,
      label: link(item.key, item.label, `${base}${item.path}`),
      ...(item.children?.length ? { children: moduleItems(item.children) } : {}),
    }));

  const items: MenuProps['items'] = [
    ...visible.map((entry) => ({ key: entry.key, label: link(entry.key, entry.label, `${base}${entry.path}`) })),
    ...(context.navigation.length
      ? [{ type: 'divider' as const }, ...moduleItems(context.navigation)]
      : []),
  ];

  const parentKeys = context.navigation.filter((item) => item.children?.length).map((item) => item.key);
  return (
    <Menu
      mode="inline"
      selectedKeys={[selected]}
      defaultOpenKeys={parentKeys}
      items={items}
      className="!border-e-0"
    />
  );
}
