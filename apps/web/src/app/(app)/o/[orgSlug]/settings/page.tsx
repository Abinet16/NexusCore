import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { OrganizationSettingsPage } from '@/features/settings/org-settings-page';

export const metadata: Metadata = { title: 'Settings' };

export default function OrganizationOrganizationSettingsPageRoute() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.SETTINGS_READ}>
      <OrganizationSettingsPage />
    </RequirePermission>
  );
}
