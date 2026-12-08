import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { InvitationsPage } from '@/features/invitations/invitations-page';

export const metadata: Metadata = { title: 'Invitations' };

export default function OrganizationInvitationsPage() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.MEMBERS_READ}>
      <InvitationsPage />
    </RequirePermission>
  );
}
