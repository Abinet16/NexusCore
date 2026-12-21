import type { ReactNode } from 'react';

import { AdminShell } from '@/features/admin/admin-shell';

/** Platform administration (`/admin/**`): gated by platform role on the client, enforced by the API. */
export default function AdminLayout({ children }: { children: ReactNode }) {
  return <AdminShell>{children}</AdminShell>;
}
