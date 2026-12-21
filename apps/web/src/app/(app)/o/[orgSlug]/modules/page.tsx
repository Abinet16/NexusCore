import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { MarketplacePage } from '@/features/modules/marketplace-page';

export const metadata: Metadata = { title: 'Module marketplace' };

export default function OrganizationModulesPage() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.MODULES_READ}>
      <MarketplacePage />
    </RequirePermission>
  );
}
