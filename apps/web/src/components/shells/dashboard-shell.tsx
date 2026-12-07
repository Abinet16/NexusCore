'use client';

import { Layout, Typography } from 'antd';
import type { ReactNode } from 'react';

/**
 * Authenticated shell (organization workspace and platform admin). Navigation is generated in Phase 9
 * from core navigation + installed modules + effective permissions (Frontend Agent brief); until then
 * the sider is an empty placeholder.
 */
export function DashboardShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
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
        <div className="flex h-14 items-center px-6 text-lg font-semibold text-[var(--color-brand)]">NexusCore</div>
      </Layout.Sider>
      <Layout>
        <Layout.Header className="flex items-center gap-3 border-b border-[var(--color-border)] !px-6">
          <Typography.Text strong>{title}</Typography.Text>
          {subtitle ? <Typography.Text type="secondary">{subtitle}</Typography.Text> : null}
        </Layout.Header>
        <Layout.Content className="p-6">{children}</Layout.Content>
      </Layout>
    </Layout>
  );
}
