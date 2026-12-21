import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { InstalledModulesPage } from '@/features/modules/installed-modules-page';

export const metadata: Metadata = { title: 'Installed modules' };

export default function OrganizationInstalledModulesPage() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.MODULES_READ}>
      <InstalledModulesPage />
    </RequirePermission>
  );
}
