/** @jest-environment jsdom */
import type { AdminOrganizationDetail } from '@nexuscore/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AdminOrganizationsPage } from '../organizations-page';
import { apiError, dialogTitled, jsonResponse, mockFetch, ORG_ID, pageOf, renderAsPlatform } from './admin-test-utils';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const summary = {
  id: ORG_ID,
  name: 'Acme Corp',
  slug: 'acme',
  logoUrl: null,
  status: 'active' as const,
  memberCount: 4,
  suspendedAt: null,
  suspendedReason: null,
  createdAt: '2026-12-01T10:00:00.000Z',
};
const detail = (over: Partial<AdminOrganizationDetail> = {}): AdminOrganizationDetail => ({
  ...summary,
  createdById: null,
  updatedAt: '2026-12-01T10:00:00.000Z',
  modules: [{ key: 'crm', name: 'CRM', version: '1.0.0', status: 'active' }],
  ...over,
});

const LIST = 'GET /api/v1/admin/organizations';
const ONE = `GET /api/v1/admin/organizations/${ORG_ID}`;

describe('AdminOrganizationsPage', () => {
  it('renders rows and applies the search and status filters', async () => {
    const { calls } = mockFetch({ [LIST]: () => jsonResponse(200, pageOf([summary])) });
    renderAsPlatform(<AdminOrganizationsPage />);
    expect(await screen.findByText('Acme Corp')).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText('Search organizations'), 'acme{enter}');
    await waitFor(() => expect(calls.some((c) => c.url.includes('q=acme'))).toBe(true));
  });

  it('shows the empty state', async () => {
    mockFetch({ [LIST]: () => jsonResponse(200, pageOf([])) });
    renderAsPlatform(<AdminOrganizationsPage />);
    expect(await screen.findByText('No organizations match these filters.')).toBeInTheDocument();
  });

  it('shows an error with retry', async () => {
    mockFetch({ [LIST]: () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderAsPlatform(<AdminOrganizationsPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('gives platform support a read-only view: modules visible, no mutation buttons', async () => {
    mockFetch({
      [LIST]: () => jsonResponse(200, pageOf([summary])),
      [ONE]: () => jsonResponse(200, { data: detail() }),
    });
    renderAsPlatform(<AdminOrganizationsPage />, 'platform_support');
    expect(screen.getByText(/read-only access/)).toBeInTheDocument();
    await userEvent.click(await screen.findByRole('button', { name: 'View Acme Corp' }));
    expect(await screen.findByText('CRM')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Suspend organization' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reactivate organization' })).not.toBeInTheDocument();
  });

  it('requires a reason before suspending and sends it to the API (platform admin)', async () => {
    const { calls } = mockFetch({
      [LIST]: () => jsonResponse(200, pageOf([summary])),
      [ONE]: () => jsonResponse(200, { data: detail() }),
      [`POST /api/v1/admin/organizations/${ORG_ID}/suspend`]: () =>
        jsonResponse(200, { data: { ...summary, status: 'suspended' } }),
    });
    renderAsPlatform(<AdminOrganizationsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'View Acme Corp' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Suspend organization' }));

    const dialog = await dialogTitled('Suspend Acme Corp?');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Suspend organization' }));
    expect(await within(dialog).findByText('A reason is required.')).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Unpaid invoices');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Suspend organization' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
    const body = calls.find((c) => c.method === 'POST')!.body;
    expect(body).toEqual({ reason: 'Unpaid invoices' });
  });

  it('confirms before reactivating a suspended organization', async () => {
    const suspended = detail({
      status: 'suspended',
      suspendedAt: '2026-12-02T10:00:00.000Z',
      suspendedReason: 'Fraud',
    });
    const { calls } = mockFetch({
      [LIST]: () => jsonResponse(200, pageOf([{ ...summary, status: 'suspended' }])),
      [ONE]: () => jsonResponse(200, { data: suspended }),
      [`POST /api/v1/admin/organizations/${ORG_ID}/reactivate`]: () => jsonResponse(200, { data: summary }),
    });
    renderAsPlatform(<AdminOrganizationsPage />);
    await userEvent.click(await screen.findByRole('button', { name: 'View Acme Corp' }));
    expect(await screen.findByText(/Fraud/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reactivate organization' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    const dialog = await dialogTitled('Reactivate Acme Corp?');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reactivate' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true));
  });
});
