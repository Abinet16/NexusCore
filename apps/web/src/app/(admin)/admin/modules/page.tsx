import type { Metadata } from 'next';

import { AdminModulesPage } from '@/features/admin/modules-page';

export const metadata: Metadata = { title: 'Modules' };

export default function AdminModulesPageRoute() {
  return <AdminModulesPage />;
}
