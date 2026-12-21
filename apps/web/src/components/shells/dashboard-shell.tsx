'use client';

import { Button, Layout, Typography } from 'antd';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';

function MenuIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 18 18"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      aria-hidden="true"
    >
      <path d="M2 4h14M2 9h14M2 14h14" />
    </svg>
  );
}

/**
 * Authenticated shell (organization workspace and platform admin). Navigation is generated in Phase 9
 * from core navigation + installed modules + effective permissions (Frontend Agent brief); until then
 * the sider holds the optional `sider` placeholder. The sider collapses below the `lg` breakpoint.
 */
export function DashboardShell({
  title,
  subtitle,
  headerStart,
  headerEnd,
  sider,
  navLabel = 'Workspace',
  children,
}: {
  title?: string;
  subtitle?: string;
  /** Left side of the header (e.g. organization switcher); replaces title/subtitle when given. */
  headerStart?: ReactNode;
  /** Right side of the header (e.g. user menu). */
  headerEnd?: ReactNode;
  sider?: ReactNode;
  /** Accessible name of the sider navigation landmark. */
  navLabel?: string;
  children: ReactNode;
}) {
  // below the `lg` breakpoint the sider collapses to nothing and is opened from the header toggle
  const [collapsed, setCollapsed] = useState(false);
  const [narrow, setNarrow] = useState(false);
  return (
    <Layout className="min-h-screen">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <Layout.Sider
        id="app-navigation"
        width={240}
        theme="light"
        breakpoint="lg"
        collapsedWidth={0}
        trigger={null}
        collapsed={collapsed}
        onBreakpoint={(broken) => {
          setNarrow(broken);
          setCollapsed(broken);
        }}
        className="border-r border-[var(--color-border)] max-lg:!fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-30"
      >
        <Link href="/" className="flex h-14 items-center px-6 text-lg font-semibold !text-[var(--color-brand)]">
          NexusCore
        </Link>
        {sider && !collapsed ? (
          <nav aria-label={navLabel} className="px-3 py-2">
            {sider}
          </nav>
        ) : null}
      </Layout.Sider>
      <Layout>
        <Layout.Header className="flex items-center justify-between gap-3 border-b border-[var(--color-border)] !px-4 sm:!px-6">
          <div className="flex min-w-0 items-center gap-3">
            {narrow ? (
              <Button
                type="text"
                icon={<MenuIcon />}
                aria-label={collapsed ? 'Open navigation' : 'Close navigation'}
                aria-expanded={!collapsed}
                aria-controls="app-navigation"
                onClick={() => setCollapsed((value) => !value)}
              />
            ) : null}
            {headerStart ?? (
              <>
                {title ? <Typography.Text strong>{title}</Typography.Text> : null}
                {subtitle ? <Typography.Text type="secondary">{subtitle}</Typography.Text> : null}
              </>
            )}
          </div>
          {headerEnd ? <div className="flex shrink-0 items-center gap-2">{headerEnd}</div> : null}
        </Layout.Header>
        <Layout.Content id="main-content" tabIndex={-1} className="min-w-0 p-4 sm:p-6">
          {children}
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
