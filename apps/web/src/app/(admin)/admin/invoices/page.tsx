import type { Metadata } from 'next';

import { AdminInvoicesPage } from '@/features/admin/invoices-page';

export const metadata: Metadata = { title: 'Invoices' };

export default function AdminInvoicesPageRoute() {
  return <AdminInvoicesPage />;
}
