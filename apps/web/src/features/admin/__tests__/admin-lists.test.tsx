/** @jest-environment jsdom */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AdminActivityPage } from '../activity-page';
import { AdminInvoicesPage } from '../invoices-page';
import { AdminPaymentsPage } from '../payments-page';
import { AdminPlansPage } from '../plans-page';
import { AdminSettingsPage } from '../settings-page';
import { AdminSubscriptionsPage } from '../subscriptions-page';
import { AdminUsersPage } from '../users-page';
import {
  apiError,
  dialogTitled,
  jsonResponse,
  mockFetch,
  ORG_ID,
  pageOf,
  renderAsPlatform,
  USER_ID,
} from './admin-test-utils';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const user = {
  id: USER_ID,
  name: 'Bob Builder',
  email: 'bob@example.test',
  emailVerified: true,
  platformRole: 'user',
  disabledAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};
const price = { id: 'pr1', currency: 'USD', amountMinor: 2900, interval: 'month', intervalCount: 1, isActive: true };
const plan = {
  id: 'p1',
  key: 'pro',
  name: 'Pro',
  description: null,
  trialDays: 14,
  sortOrder: 1,
  prices: [price],
  entitlements: [],
  isPublic: true,
  isActive: true,
  metadata: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const subscription = {
  id: 's1',
  organizationId: ORG_ID,
  organizationName: 'Acme Corp',
  status: 'past_due',
  plan: { id: 'p1', key: 'pro', name: 'Pro' },
  price,
  currency: 'USD',
  currentPeriodStart: '2026-12-01T00:00:00.000Z',
  currentPeriodEnd: '2027-01-01T00:00:00.000Z',
  trialStartsAt: null,
  trialEndsAt: null,
  cancelAtPeriodEnd: false,
  cancelledAt: null,
  endedAt: null,
  scheduledChange: null,
  version: 1,
  createdAt: '2026-12-01T00:00:00.000Z',
};
const payment = {
  id: 'abcdef12-0000-4000-8000-000000000000',
  organizationId: ORG_ID,
  invoiceId: null,
  subscriptionId: null,
  paymentMethodId: null,
  provider: 'stripe',
  status: 'succeeded',
  amountMinor: 2900,
  amountRefundedMinor: 0,
  currency: 'USD',
  failureCode: null,
  failureMessage: null,
  expiresAt: null,
  paidAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};
const invoice = {
  id: 'inv-1',
  organizationId: ORG_ID,
  number: 'INV-0001',
  status: 'open',
  currency: 'USD',
  totalMinor: 2900,
  amountPaidMinor: 0,
  amountDueMinor: 2900,
  periodStart: null,
  periodEnd: null,
  issuedAt: null,
  dueAt: null,
  paidAt: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};
const invoiceDetail = {
  ...invoice,
  subscriptionId: null,
  subtotalMinor: 2900,
  discountMinor: 0,
  taxRateBps: 0,
  taxMinor: 0,
  voidedAt: null,
  billingDetails: null,
  notes: null,
  items: [
    {
      id: 'i1',
      type: 'subscription',
      description: 'Pro plan',
      quantity: 1,
      unitAmountMinor: 2900,
      amountMinor: 2900,
      planPriceId: null,
      periodStart: null,
      periodEnd: null,
    },
  ],
};

describe('admin list pages', () => {
  it('users: rows, detail with memberships, support has no disable button', async () => {
    mockFetch({
      'GET /api/v1/admin/users': () => jsonResponse(200, pageOf([user])),
      [`GET /api/v1/admin/users/${USER_ID}`]: () =>
        jsonResponse(200, {
          data: {
            ...user,
            memberships: [
              { organizationId: ORG_ID, organizationName: 'Acme Corp', organizationSlug: 'acme', status: 'active' },
            ],
          },
        }),
    });
    renderAsPlatform(<AdminUsersPage />, 'platform_support');
    expect(await screen.findByText('Bob Builder')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View bob@example.test' }));
    expect(await screen.findByText('Acme Corp')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disable user' })).not.toBeInTheDocument();
  });

  it('users: admin disables after confirmation', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/admin/users': () => jsonResponse(200, pageOf([user])),
      [`GET /api/v1/admin/users/${USER_ID}`]: () => jsonResponse(200, { data: { ...user, memberships: [] } }),
      [`POST /api/v1/admin/users/${USER_ID}/disable`]: () =>
        jsonResponse(200, { data: { id: USER_ID, email: user.email, disabledAt: '2026-12-02T00:00:00.000Z' } }),
    });
    renderAsPlatform(<AdminUsersPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'View bob@example.test' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Disable user' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const confirm = await dialogTitled('Disable bob@example.test?');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Disable user' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
  });

  it('users: empty and error states', async () => {
    mockFetch({ 'GET /api/v1/admin/users': () => jsonResponse(200, pageOf([])) });
    const first = renderAsPlatform(<AdminUsersPage />);
    expect(await screen.findByText('No users match these filters.')).toBeInTheDocument();
    first.unmount();
    mockFetch({ 'GET /api/v1/admin/users': () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderAsPlatform(<AdminUsersPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('plans: lists plans with prices; admin sees management buttons, support does not', async () => {
    mockFetch({ 'GET /api/v1/admin/billing/plans': () => jsonResponse(200, { data: [plan] }) });
    const admin = renderAsPlatform(<AdminPlansPage />);
    expect(await screen.findByText('Pro')).toBeInTheDocument();
    expect(screen.getByText(/\$29\.00 \/ month/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create plan' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive Pro' })).toBeInTheDocument();
    admin.unmount();

    mockFetch({ 'GET /api/v1/admin/billing/plans': () => jsonResponse(200, { data: [plan] }) });
    renderAsPlatform(<AdminPlansPage />, 'platform_support');
    expect(await screen.findByText('Pro')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create plan' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive Pro' })).not.toBeInTheDocument();
  });

  it('plans: archiving patches isActive=false after confirmation', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/admin/billing/plans': () => jsonResponse(200, { data: [plan] }),
      'PATCH /api/v1/admin/billing/plans/p1': () => jsonResponse(200, { data: { ...plan, isActive: false } }),
    });
    renderAsPlatform(<AdminPlansPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'Archive Pro' }));
    const confirm = await dialogTitled('Archive Pro?');
    await userEvent.click(within(confirm).getByRole('button', { name: 'Archive plan' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ isActive: false }));
  });

  it('subscriptions: rows and status filter query', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/admin/billing/subscriptions': () => jsonResponse(200, pageOf([subscription])),
    });
    renderAsPlatform(<AdminSubscriptionsPage />);
    expect(await screen.findByText('Acme Corp')).toBeInTheDocument();
    expect(screen.getByText('past due')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Filter by plan key'), 'pro{enter}');
    await waitFor(() => expect(calls.some((c) => c.url.includes('planKey=pro'))).toBe(true));
  });

  it('subscriptions: empty state', async () => {
    mockFetch({ 'GET /api/v1/admin/billing/subscriptions': () => jsonResponse(200, pageOf([])) });
    renderAsPlatform(<AdminSubscriptionsPage />);
    expect(await screen.findByText('No subscriptions match these filters.')).toBeInTheDocument();
  });

  it('payments: rows and detail drawer', async () => {
    mockFetch({
      'GET /api/v1/admin/billing/payments': () => jsonResponse(200, pageOf([payment])),
      [`GET /api/v1/admin/billing/payments/${payment.id}`]: () => jsonResponse(200, { data: payment }),
    });
    renderAsPlatform(<AdminPaymentsPage />);
    expect(await screen.findByText('abcdef12')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'View payment abcdef12' }));
    expect(await screen.findByText(payment.id)).toBeInTheDocument();
  });

  it('payments: error state', async () => {
    mockFetch({ 'GET /api/v1/admin/billing/payments': () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderAsPlatform(<AdminPaymentsPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });

  it('invoices: detail shows items; admin can void an open invoice, support cannot', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/admin/billing/invoices': () => jsonResponse(200, pageOf([invoice])),
      'GET /api/v1/admin/billing/invoices/inv-1': () => jsonResponse(200, { data: invoiceDetail }),
      'POST /api/v1/admin/billing/invoices/inv-1/void': () =>
        jsonResponse(200, { data: { ...invoice, status: 'void' } }),
    });
    const admin = renderAsPlatform(<AdminInvoicesPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'View invoice INV-0001' }));
    expect(await screen.findByText('Pro plan')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Void invoice' }));
    const dialog = await dialogTitled('Void this invoice?');
    await userEvent.type(dialog.querySelector('textarea')!, 'duplicate');
    await userEvent.click(dialog.querySelector('.ant-btn-dangerous')!);
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'duplicate' }));
    admin.unmount();

    renderAsPlatform(<AdminInvoicesPage />, 'platform_support');
    await userEvent.click(await screen.findByRole('button', { name: 'View invoice INV-0001' }));
    expect(await screen.findByText('Pro plan')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Void invoice' })).not.toBeInTheDocument();
  });

  it('settings: admin edits and saves, support sees a disabled form without save', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/admin/settings': () => jsonResponse(200, { data: { 'platform.signup_enabled': true } }),
      'PATCH /api/v1/admin/settings': () => jsonResponse(200, { data: { 'platform.signup_enabled': false } }),
    });
    const admin = renderAsPlatform(<AdminSettingsPage />);
    await userEvent.click(await screen.findByRole('switch'));
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ 'platform.signup_enabled': false }),
    );
    admin.unmount();

    mockFetch({ 'GET /api/v1/admin/settings': () => jsonResponse(200, { data: { 'platform.signup_enabled': true } }) });
    renderAsPlatform(<AdminSettingsPage />, 'platform_support');
    expect(await screen.findByRole('switch')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save settings' })).not.toBeInTheDocument();
  });

  it('activity: rows, prefix filter and cursor load more', async () => {
    const entry = (id: string, action: string) => ({
      id,
      organizationId: ORG_ID,
      actorType: 'platform_admin',
      actorUserId: null,
      actorMembershipId: null,
      action,
      outcome: 'success',
      resourceType: 'organization',
      resourceId: null,
      metadata: null,
      ipAddress: null,
      userAgent: null,
      requestId: null,
      createdAt: '2026-12-01T10:00:00.000Z',
    });
    const cursor = (items: unknown[], nextCursor: string | null) =>
      jsonResponse(200, { data: items, meta: { pagination: { type: 'cursor', limit: 25, nextCursor } } });
    const { calls } = mockFetch({
      'GET /api/v1/admin/audit-logs': () => {
        const last = calls[calls.length - 1]!.url;
        if (last.includes('cursor=c1')) return cursor([entry('e2', 'platform.user_disabled')], null);
        return cursor([entry('e1', 'platform.organization_suspended')], 'c1');
      },
    });
    renderAsPlatform(<AdminActivityPage />, 'platform_support');
    expect(await screen.findByText('platform.organization_suspended')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('platform.user_disabled')).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText('Action prefix'), 'platform.');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    await waitFor(() => expect(calls.some((c) => decodeURIComponent(c.url).includes('action=platform.*'))).toBe(true));
  });
});
