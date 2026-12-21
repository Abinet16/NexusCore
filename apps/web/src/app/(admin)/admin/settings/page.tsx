import type { Metadata } from 'next';

import { AdminSettingsPage } from '@/features/admin/settings-page';

export const metadata: Metadata = { title: 'Platform settings' };

export default function AdminSettingsPageRoute() {
  return <AdminSettingsPage />;
}
