import type { Metadata } from 'next';

import { AdminPaymentsPage } from '@/features/admin/payments-page';

export const metadata: Metadata = { title: 'Payments' };

export default function AdminPaymentsPageRoute() {
  return <AdminPaymentsPage />;
}
