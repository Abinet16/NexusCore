import type { Metadata } from 'next';

import { AdminSubscriptionsPage } from '@/features/admin/subscriptions-page';

export const metadata: Metadata = { title: 'Subscriptions' };

export default function AdminSubscriptionsPageRoute() {
  return <AdminSubscriptionsPage />;
}
