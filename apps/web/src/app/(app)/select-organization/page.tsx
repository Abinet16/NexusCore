import type { Metadata } from 'next';

import { AccountShell } from '@/components/shells/account-shell';
import { OrganizationPicker } from '@/features/organizations/organization-picker';

export const metadata: Metadata = { title: 'Organizations' };

export default function SelectOrganizationPage() {
  return (
    <AccountShell>
      <OrganizationPicker />
    </AccountShell>
  );
}
