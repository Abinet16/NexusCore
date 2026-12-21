/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';

import { apiError, ORG_ID, pageOf, renderInWorkspace } from '@/test/workspace';
import { jsonResponse, mockFetch } from '@/test/render';

import { OrganizationOverview } from '../organization-overview';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const o = `/api/v1/orgs/${ORG_ID}`;
const subscription = {
  id: 's1',
  status: 'active',
  plan: { id: 'p1', key: 'pro', name: 'Pro' },
  currentPeriodEnd: '2027-01-01T00:00:00.000Z',
  trialEndsAt: null,
  cancelAtPeriodEnd: false,
};
const usage = [
  { featureKey: 'limit.members', type: 'limit', enabled: true, limit: 10, used: 4, periodStart: null, periodEnd: null },
];
const member = {
  id: 'm1',
  user: { id: 'u1', name: 'Ada Lovelace', email: 'a@x.test', image: null },
  status: 'active',
  joinedAt: '2026-12-01T00:00:00.000Z',
  roles: [],
};
const invoice = {
  id: 'i1',
  number: 'INV-001',
  status: 'paid',
  currency: 'USD',
  totalMinor: 1000,
  amountPaidMinor: 1000,
  amountDueMinor: 0,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const auditEntry = { id: 'a1', action: 'member.invited', createdAt: '2026-12-02T00:00:00.000Z' };

const routes = (over: Record<string, () => Response> = {}): Record<string, () => Response> => ({
  [`GET ${o}`]: () => jsonResponse(404, apiError('NOT_FOUND')),
  [`GET ${o}/billing/subscription`]: () => jsonResponse(200, { data: subscription }),
  [`GET ${o}/billing/usage`]: () => jsonResponse(200, { data: usage }),
  [`GET ${o}/members`]: () => jsonResponse(200, pageOf([member])),
  [`GET ${o}/billing/invoices`]: () => jsonResponse(200, pageOf([invoice])),
  [`GET ${o}/audit-logs`]: () =>
    jsonResponse(200, { data: [auditEntry], meta: { pagination: { type: 'cursor', nextCursor: null } } }),
  ...over,
});

const ALL = ['billing.read', 'members.read', 'modules.read', 'audit.read'];

describe('OrganizationOverview dashboard', () => {
  it('renders every card the caller can access with data', async () => {
    mockFetch(routes());
    renderInWorkspace(<OrganizationOverview />, { permissions: ALL });
    expect(await screen.findByTestId('subscription-status')).toHaveTextContent('active');
    expect(screen.getByText('Pro')).toBeInTheDocument();
    expect(await screen.findByTestId('usage-limit.members')).toBeInTheDocument();
    expect(await screen.findByTestId('members-total')).toHaveTextContent('1 member');
    expect(await screen.findByText('INV-001')).toBeInTheDocument();
    expect(await screen.findByText('member.invited')).toBeInTheDocument();
    expect(screen.getByTestId('card-modules')).toBeInTheDocument();
    expect(screen.getByText('No modules installed')).toBeInTheDocument();
  });

  it('hides cards (and skips their requests) the caller has no permission for', async () => {
    const { calls } = mockFetch(routes());
    renderInWorkspace(<OrganizationOverview />, { permissions: ['members.read'] });
    expect(await screen.findByTestId('card-members')).toBeInTheDocument();
    for (const id of ['subscription', 'usage', 'invoices', 'activity', 'modules']) {
      expect(screen.queryByTestId(`card-${id}`)).toBeNull();
    }
    expect(calls.map((c) => c.url)).toEqual([expect.stringContaining('/members')]);
  });

  it('renders no cards for a caller without any dashboard permission', () => {
    mockFetch(routes());
    renderInWorkspace(<OrganizationOverview />, { permissions: [] });
    expect(screen.queryByTestId('dashboard-cards')).toBeNull();
  });

  it('shows skeletons while loading', () => {
    mockFetch(routes({ [`GET ${o}/billing/subscription`]: () => new Promise<Response>(() => undefined) as never }));
    renderInWorkspace(<OrganizationOverview />, { permissions: ['billing.read'] });
    expect(screen.getByTestId('card-subscription-loading')).toBeInTheDocument();
  });

  it('shows empty states', async () => {
    mockFetch(
      routes({
        [`GET ${o}/members`]: () => jsonResponse(200, pageOf([])),
        [`GET ${o}/billing/invoices`]: () => jsonResponse(200, pageOf([])),
        [`GET ${o}/billing/usage`]: () => jsonResponse(200, { data: [] }),
        [`GET ${o}/audit-logs`]: () =>
          jsonResponse(200, { data: [], meta: { pagination: { type: 'cursor', nextCursor: null } } }),
      }),
    );
    renderInWorkspace(<OrganizationOverview />, { permissions: ALL });
    expect(await screen.findByText('No members yet')).toBeInTheDocument();
    expect(await screen.findByText('No invoices yet')).toBeInTheDocument();
    expect(await screen.findByText('No limited features to track')).toBeInTheDocument();
    expect(await screen.findByText('No recent activity')).toBeInTheDocument();
  });

  it('shows an error with retry for a failing card while the others still render', async () => {
    mockFetch(routes({ [`GET ${o}/members`]: () => jsonResponse(500, apiError('INTERNAL_ERROR')) }));
    renderInWorkspace(<OrganizationOverview />, { permissions: ['members.read', 'billing.read'] });
    const card = await screen.findByTestId('card-members');
    await waitFor(() => expect(card.querySelector('[role="alert"]')).not.toBeNull());
    expect(card).toHaveTextContent('Retry');
    expect(await screen.findByTestId('subscription-status')).toBeInTheDocument();
  });
});
