import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { RolesPage } from '@/features/roles/roles-page';

export const metadata: Metadata = { title: 'Roles & permissions' };

export default function OrganizationRolesPage() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.ROLES_READ}>
      <RolesPage />
    </RequirePermission>
  );
}
