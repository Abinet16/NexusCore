import type { Metadata } from 'next';

import { AdminOrganizationsPage } from '@/features/admin/organizations-page';

export const metadata: Metadata = { title: 'Organizations' };

export default function AdminOrganizationsPageRoute() {
  return <AdminOrganizationsPage />;
}
