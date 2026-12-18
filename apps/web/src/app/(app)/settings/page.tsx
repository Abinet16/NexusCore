import type { Metadata } from 'next';

import { AccountShell } from '@/components/shells/account-shell';
import { PersonalSettingsPage } from '@/features/settings/personal-settings-page';

export const metadata: Metadata = { title: 'Account settings' };

export default function AccountSettingsPage() {
  return (
    <AccountShell>
      <PersonalSettingsPage />
    </AccountShell>
  );
}
