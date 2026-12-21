'use client';

import { Menu, type MenuProps } from 'antd';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export const ADMIN_NAV = [
  { key: 'organizations', label: 'Organizations', path: '/admin/organizations' },
  { key: 'users', label: 'Users', path: '/admin/users' },
  { key: 'plans', label: 'Plans', path: '/admin/plans' },
  { key: 'subscriptions', label: 'Subscriptions', path: '/admin/subscriptions' },
  { key: 'payments', label: 'Payments', path: '/admin/payments' },
  { key: 'invoices', label: 'Invoices', path: '/admin/invoices' },
  { key: 'modules', label: 'Modules', path: '/admin/modules' },
  { key: 'settings', label: 'Platform settings', path: '/admin/settings' },
  { key: 'activity', label: 'Activity', path: '/admin/activity' },
] as const;

/** Sider navigation of the platform administration area (separate from the organization workspace). */
export function AdminNav() {
  const pathname = usePathname();
  const selected = ADMIN_NAV.find((entry) => pathname === entry.path || pathname.startsWith(`${entry.path}/`));
  const items: MenuProps['items'] = [
    ...ADMIN_NAV.map((entry) => ({ key: entry.key, label: <Link href={entry.path}>{entry.label}</Link> })),
    { type: 'divider' },
    { key: 'back', label: <Link href="/select-organization">Back to workspace</Link> },
  ];
  return <Menu mode="inline" selectedKeys={selected ? [selected.key] : []} items={items} className="!border-0" />;
}
