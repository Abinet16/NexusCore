import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { BillingPage } from '@/features/billing/billing-page';

export const metadata: Metadata = { title: 'Billing' };

export default function OrganizationBillingPage() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.BILLING_READ}>
      <BillingPage />
    </RequirePermission>
  );
}
