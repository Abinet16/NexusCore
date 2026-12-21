'use client';

import { Layout, Typography } from 'antd';
import Link from 'next/link';
import type { ReactNode } from 'react';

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
  return (
    <Layout className="min-h-screen">
      <Layout.Sider
        width={240}
        theme="light"
        breakpoint="lg"
        collapsedWidth={0}
        className="border-r border-[var(--color-border)]"
      >
        <Link href="/" className="flex h-14 items-center px-6 text-lg font-semibold !text-[var(--color-brand)]">
          NexusCore
        </Link>
        {sider ? (
          <nav aria-label={navLabel} className="px-3 py-2">
            {sider}
          </nav>
        ) : null}
      </Layout.Sider>
      <Layout>
        <Layout.Header className="flex items-center justify-between gap-3 border-b border-[var(--color-border)] !px-4 sm:!px-6">
          <div className="flex min-w-0 items-center gap-3">
            {headerStart ?? (
              <>
                {title ? <Typography.Text strong>{title}</Typography.Text> : null}
                {subtitle ? <Typography.Text type="secondary">{subtitle}</Typography.Text> : null}
              </>
            )}
          </div>
          {headerEnd ? <div className="flex shrink-0 items-center gap-2">{headerEnd}</div> : null}
        </Layout.Header>
        <Layout.Content className="p-4 max-lg:pt-14 sm:p-6 sm:max-lg:pt-14">
          <main>{children}</main>
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
