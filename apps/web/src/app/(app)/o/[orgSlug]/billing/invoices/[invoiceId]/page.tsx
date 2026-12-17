import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { InvoiceDetail } from '@/features/billing/invoices';

export const metadata: Metadata = { title: 'Invoice' };

export default async function InvoiceDetailPage({ params }: PageProps<'/o/[orgSlug]/billing/invoices/[invoiceId]'>) {
  const { invoiceId } = await params;
  return (
    <RequirePermission permission={CORE_PERMISSIONS.BILLING_READ}>
      <InvoiceDetail invoiceId={invoiceId} />
    </RequirePermission>
  );
}
