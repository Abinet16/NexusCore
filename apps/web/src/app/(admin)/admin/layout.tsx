import type { ReactNode } from 'react';

import { DashboardShell } from '@/components/shells/dashboard-shell';

/** Platform administration (`/admin/**`). Platform-role guard arrives with Phase 4; the API enforces it. */
export default function AdminLayout({ children }: { children: ReactNode }) {
  return <DashboardShell title="Platform administration">{children}</DashboardShell>;
}
