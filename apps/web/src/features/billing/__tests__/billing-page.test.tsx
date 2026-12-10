/** @jest-environment jsdom */
import { screen } from '@testing-library/react';

import { jsonResponse, mockFetch } from '@/test/render';
import { ORG_ID, renderInWorkspace } from '@/test/workspace';

import { BillingPage } from '../billing-page';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}/billing`;
const price = (id: string, amountMinor: number) => ({
  id,
  currency: 'USD',
  amountMinor,
  interval: 'month',
  intervalCount: 1,
  isActive: true,
});
const plan = (key: string, isCurrent: boolean, amountMinor: number) => ({
  id: `plan-${key}`,
  key,
  name: key.toUpperCase(),
  description: null,
  trialDays: 0,
  sortOrder: 0,
  prices: [price(`price-${key}`, amountMinor)],
  entitlements: [],
  isCurrent,
});
const subscription = {
  id: 's1',
  organizationId: ORG_ID,
  status: 'trialing',
  plan: { id: 'plan-free', key: 'free', name: 'FREE' },
  price: price('price-free', 0),
  currency: 'USD',
  currentPeriodStart: '2026-12-01T00:00:00.000Z',
  currentPeriodEnd: '2027-01-01T00:00:00.000Z',
  trialStartsAt: null,
  trialEndsAt: '2026-12-15T00:00:00.000Z',
  cancelAtPeriodEnd: false,
  cancelledAt: null,
  endedAt: null,
  scheduledChange: null,
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const meter = (featureKey: string, used: number | null, limit: number | null) => ({
  featureKey,
  type: 'metered',
  enabled: true,
  limit,
  used,
  periodStart: '2026-12-01T00:00:00.000Z',
  periodEnd: '2027-01-01T00:00:00.000Z',
});
const routes = {
  [`GET ${BASE}/usage`]: () =>
    jsonResponse(200, { data: [meter('api_calls', 40, 100), meter('seats', null, null), meter('exports', 5, null)] }),
  [`GET ${BASE}/usage/records`]: () =>
    jsonResponse(200, {
      data: [
        {
          id: 'u1',
          featureKey: 'api_calls',
          quantity: 7,
          periodStart: '2026-12-01T00:00:00.000Z',
          occurredAt: '2026-12-02T00:00:00.000Z',
          source: null,
        },
      ],
      meta: { pagination: { type: 'cursor', limit: 10, nextCursor: null } },
    }),
  [`GET ${BASE}/subscription`]: () => jsonResponse(200, { data: subscription }),
  [`GET ${BASE}/plans`]: () => jsonResponse(200, { data: [plan('free', true, 0), plan('pro', false, 2900)] }),
};

describe('BillingPage', () => {
  it('shows the subscription and a change-plan action for managers', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingPage />, { permissions: ['billing.read', 'billing.manage'] });
    expect(await screen.findByTestId('subscription-status')).toHaveTextContent('trialing');
    expect(await screen.findByRole('button', { name: 'Change plan' })).toBeInTheDocument();
  });

  it('hides change-plan without billing.manage', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingPage />, { permissions: ['billing.read'] });
    expect(await screen.findByTestId('plan-pro')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change plan' })).toBeNull();
  });

  it('shows usage meters and records for readers', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingPage />, { permissions: ['billing.read'] });
    expect(await screen.findByTestId('usage-api_calls')).toHaveTextContent('40 / 100');
    expect(screen.getByTestId('usage-seats')).toHaveTextContent('— / Unlimited');
    expect(screen.getByTestId('usage-exports')).toHaveTextContent('5 / Unlimited');
    expect(await screen.findByText('api_calls', { selector: 'td' })).toBeInTheDocument();
  });

  it('hides usage without billing.read', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingPage />, { permissions: ['billing.manage'] });
    expect(await screen.findByTestId('plan-pro')).toBeInTheDocument();
    expect(screen.queryByText('Usage')).toBeNull();
  });
});
