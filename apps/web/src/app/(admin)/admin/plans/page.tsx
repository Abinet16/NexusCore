import type { Metadata } from 'next';

import { AdminPlansPage } from '@/features/admin/plans-page';

export const metadata: Metadata = { title: 'Plans' };

export default function AdminPlansPageRoute() {
  return <AdminPlansPage />;
}
