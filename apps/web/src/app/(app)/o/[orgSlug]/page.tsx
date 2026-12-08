import type { Metadata } from 'next';

import { OrganizationOverview } from '@/features/workspace/organization-overview';

export const metadata: Metadata = { title: 'Overview' };

export default function OrganizationOverviewPage() {
  return <OrganizationOverview />;
}
