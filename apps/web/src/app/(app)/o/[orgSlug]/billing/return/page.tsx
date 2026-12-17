import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { BillingReturn } from '@/features/billing/return-page';

export const metadata: Metadata = { title: 'Payment' };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export default async function BillingReturnPage({ searchParams }: PageProps<'/o/[orgSlug]/billing/return'>) {
  const params = await searchParams;
  return (
    <RequirePermission permission={CORE_PERMISSIONS.BILLING_READ}>
      <BillingReturn status={first(params.status)} invoiceId={first(params.invoiceId)} />
    </RequirePermission>
  );
}
