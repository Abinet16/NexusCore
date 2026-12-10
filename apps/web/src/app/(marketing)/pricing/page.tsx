import type { Metadata } from 'next';

import { PricingPage } from '@/features/billing/pricing-page';

export const metadata: Metadata = { title: 'Pricing' };

export default function Pricing() {
  return <PricingPage />;
}
