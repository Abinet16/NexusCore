'use client';

import type { ReactNode } from 'react';

import { DashboardShell } from '@/components/shells/dashboard-shell';

import { NotificationBell } from '../notifications/notification-bell';
import { UserMenu } from '../session/user-menu';
import { AdminNav } from './admin-nav';
import { RequirePlatformRole } from './access';

/** Layout of `/admin/**`: own navigation, header and the platform-role gate. */
export function AdminShell({ children }: { children: ReactNode }) {
  return (
    <DashboardShell
      title="Platform administration"
      navLabel="Platform administration"
      sider={<AdminNav />}
      headerEnd={
        <>
          <NotificationBell />
          <UserMenu />
        </>
      }
    >
      <RequirePlatformRole>{children}</RequirePlatformRole>
    </DashboardShell>
  );
}
