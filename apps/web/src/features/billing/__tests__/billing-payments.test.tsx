/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch } from '@/test/render';
import { ORG_ID, renderInWorkspace } from '@/test/workspace';

import { BillingProfileForm } from '../billing-profile';
import { InvoicesSection } from '../invoices';
import { PaymentMethodsSection } from '../payment-methods';
import { redirectTo, takePendingInvoice } from '../redirect';
import { BillingReturn } from '../return-page';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);
jest.mock('../redirect', () => ({
  redirectTo: jest.fn(),
  rememberPendingInvoice: jest.fn(),
  takePendingInvoice: jest.fn(() => undefined),
  returnUrl: (slug: string, status: string) => `http://localhost/o/${slug}/billing/return?status=${status}`,
}));

const BASE = `/api/v1/orgs/${ORG_ID}/billing`;
const invoice = (id: string, status: string) => ({
  id,
  number: `INV-${id}`,
  status,
  currency: 'USD',
  totalMinor: 2900,
  amountPaidMinor: 0,
  amountDueMinor: 2900,
  periodStart: null,
  periodEnd: null,
  issuedAt: null,
  dueAt: null,
  paidAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
});
const method = (id: string, isDefault: boolean) => ({
  id,
  provider: 'stripe',
  type: 'card',
  brand: 'visa',
  last4: id === 'pm1' ? '4242' : '1111',
  expMonth: 4,
  expYear: 2030,
  isDefault,
  status: 'active',
  createdAt: '2026-12-01T00:00:00.000Z',
});
const profile = {
  legalName: 'Acme Inc',
  email: 'b@acme.test',
  addressLine1: null,
  addressLine2: null,
  city: null,
  region: null,
  postalCode: null,
  country: 'US',
  taxId: null,
  taxExempt: true,
};
const page = { pagination: { type: 'page', page: 1, pageSize: 10, totalItems: 2, totalPages: 1 } };
const routes = {
  [`GET ${BASE}/invoices`]: () => jsonResponse(200, { data: [invoice('a', 'open'), invoice('b', 'paid')], meta: page }),
  [`POST ${BASE}/invoices/a/pay`]: () =>
    jsonResponse(200, { data: { paymentId: 'p', invoiceId: 'a', checkoutUrl: 'https://pay.test/x', expiresAt: 'x' } }),
  [`GET ${BASE}/payment-methods`]: () => jsonResponse(200, { data: [method('pm1', true), method('pm2', false)] }),
  [`POST ${BASE}/payment-methods/pm2/default`]: () => jsonResponse(200, { data: method('pm2', true) }),
  [`DELETE ${BASE}/payment-methods/pm2`]: () => jsonResponse(204, undefined),
  [`GET ${BASE}/profile`]: () => jsonResponse(200, { data: profile }),
  [`GET ${BASE}/subscription`]: () => jsonResponse(200, { data: { status: 'active' } }),
};

describe('billing invoices', () => {
  it('lists invoices; Pay only on open invoices and redirects to checkout', async () => {
    const { calls } = mockFetch(routes);
    renderInWorkspace(<InvoicesSection />, { permissions: ['billing.read', 'billing.manage'] });
    expect(await screen.findByText('INV-a')).toBeInTheDocument();
    expect(screen.getAllByText('$29.00')).toHaveLength(2);
    const pay = screen.getAllByRole('button', { name: 'Pay' });
    expect(pay).toHaveLength(1);
    await userEvent.click(pay[0]!);
    await waitFor(() => expect(redirectTo).toHaveBeenCalledWith('https://pay.test/x'));
    expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/invoices/a/pay'))).toBe(true);
  });

  it('hides Pay without billing.manage', async () => {
    mockFetch(routes);
    renderInWorkspace(<InvoicesSection />, { permissions: ['billing.read'] });
    expect(await screen.findByText('INV-a')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pay' })).toBeNull();
    expect(screen.getAllByText('PDF')).toHaveLength(2);
  });
});

describe('payment methods', () => {
  it('shows default tag and set-default / remove for managers', async () => {
    const { calls } = mockFetch(routes);
    renderInWorkspace(<PaymentMethodsSection />, { permissions: ['billing.read', 'billing.manage'] });
    expect(await screen.findByText(/4242/)).toBeInTheDocument();
    expect(screen.getByText('Default')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add payment method' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: 'Set default' }));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith('/payment-methods/pm2/default'))).toBe(true));
  });

  it('hides actions without billing.manage', async () => {
    mockFetch(routes);
    renderInWorkspace(<PaymentMethodsSection />, { permissions: ['billing.read'] });
    expect(await screen.findByText(/4242/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Set default' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add payment method' })).toBeNull();
  });
});

describe('billing profile', () => {
  it('is read-only without billing.manage and shows taxExempt', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingProfileForm />, { permissions: ['billing.read'] });
    const input = await screen.findByLabelText('Legal name');
    expect(input).toHaveValue('Acme Inc');
    expect(input).toBeDisabled();
    expect(screen.getByTestId('tax-exempt')).toHaveTextContent('Yes');
    expect(screen.queryByRole('button', { name: 'Save profile' })).toBeNull();
  });

  it('is editable with billing.manage', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingProfileForm />, { permissions: ['billing.read', 'billing.manage'] });
    expect(await screen.findByLabelText('Legal name')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save profile' })).toBeInTheDocument();
  });
});

describe('billing return page', () => {
  it('shows success once the subscription is active', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingReturn status="success" />, { permissions: ['billing.read'] });
    expect(await screen.findByText('Payment received')).toBeInTheDocument();
  });

  it('waits for the remembered change-plan invoice instead of the subscription', async () => {
    jest.mocked(takePendingInvoice).mockReturnValueOnce('a');
    mockFetch({ ...routes, [`GET ${BASE}/invoices/a`]: () => jsonResponse(200, { data: invoice('a', 'open') }) });
    renderInWorkspace(<BillingReturn status="success" />, { permissions: ['billing.read'] });
    expect(await screen.findByText(/processing|confirm/i)).toBeInTheDocument();
    expect(screen.queryByText('Payment received')).not.toBeInTheDocument();
  });

  it('shows cancel state', async () => {
    mockFetch(routes);
    renderInWorkspace(<BillingReturn status="cancel" />, { permissions: ['billing.read'] });
    expect(await screen.findByText('Payment cancelled')).toBeInTheDocument();
  });
});
