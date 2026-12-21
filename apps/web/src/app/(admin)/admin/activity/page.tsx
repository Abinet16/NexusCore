import type { Metadata } from 'next';

import { AdminActivityPage } from '@/features/admin/activity-page';

export const metadata: Metadata = { title: 'Activity' };

export default function AdminActivityPageRoute() {
  return <AdminActivityPage />;
}
