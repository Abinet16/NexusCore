import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { MembersPage } from '@/features/members/members-page';

export const metadata: Metadata = { title: 'Members' };

export default function OrganizationMembersPage() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.MEMBERS_READ}>
      <MembersPage />
    </RequirePermission>
  );
}
