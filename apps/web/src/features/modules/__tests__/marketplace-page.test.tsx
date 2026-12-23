/** @jest-environment jsdom */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch } from '@/test/render';
import { apiError, ORG_ID, renderInWorkspace } from '@/test/workspace';

import { MarketplacePage } from '../marketplace-page';
import { catalogModule } from './fixtures';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}/modules`;
const catalog = [
  catalogModule(),
  catalogModule({
    key: 'hr',
    name: 'HR',
    description: 'People',
    entitlementStatus: 'missing',
    features: [{ key: 'module.hr', enabled: false }],
    installable: false,
    blockedReasons: [{ code: 'FEATURE_MISSING', feature: 'module.hr' }],
  }),
  catalogModule({
    key: 'pm',
    name: 'Projects',
    description: 'Plan work',
    installation: { status: 'active', version: '1.0.0' },
    installable: false,
    blockedReasons: [{ code: 'ALREADY_INSTALLED' }],
  }),
];
const routes = (extra: Record<string, () => Response> = {}) => ({
  [`GET ${BASE}/catalog`]: () => jsonResponse(200, { data: catalog }),
  ...extra,
});

describe('MarketplacePage', () => {
  it('lists modules with availability, plan-required and installed states', async () => {
    mockFetch(routes());
    renderInWorkspace(<MarketplacePage />);
    expect(await screen.findByText('Customer relationships')).toBeInTheDocument();
    expect(screen.getByText('Available')).toBeInTheDocument();
    expect(screen.getByText('Plan upgrade required')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Install CRM' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Install HR' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Install Projects' })).toBeNull();
  });

  it('shows blockers and a plans link in the details drawer', async () => {
    mockFetch(routes());
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MarketplacePage />);
    await user.click(await screen.findByRole('button', { name: 'Details of HR' }));
    const drawer = await screen.findByRole('dialog');
    expect(within(drawer).getByText('This module cannot be installed yet')).toBeInTheDocument();
    expect(within(drawer).getByText(/does not include the “module.hr” feature/)).toBeInTheDocument();
    expect(within(drawer).getByRole('link', { name: 'View plans and upgrade' })).toHaveAttribute(
      'href',
      '/o/acme/billing',
    );
  });

  it('installs a module', async () => {
    const { calls } = mockFetch(
      routes({
        [`POST ${BASE}/crm/install`]: () => jsonResponse(201, { data: { moduleKey: 'crm', status: 'installing' } }),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MarketplacePage />);
    await user.click(await screen.findByRole('button', { name: 'Install CRM' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ version: '1.0.0' }));
  });

  it('shows an entitlement error when the API refuses the install', async () => {
    mockFetch(routes({ [`POST ${BASE}/crm/install`]: () => jsonResponse(403, apiError('ENTITLEMENT_REQUIRED')) }));
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MarketplacePage />);
    await user.click(await screen.findByRole('button', { name: 'Install CRM' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Upgrade your plan to install it');
  });

  it('hides install actions without modules.install', async () => {
    mockFetch(routes());
    renderInWorkspace(<MarketplacePage />, { permissions: ['modules.read'] });
    expect(await screen.findByText('Customer relationships')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Install CRM' })).toBeNull();
    expect(screen.getByText(/requires the modules.install permission/)).toBeInTheDocument();
  });

  it('shows an error with retry when the catalog fails', async () => {
    mockFetch({ [`GET ${BASE}/catalog`]: () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderInWorkspace(<MarketplacePage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    mockFetch({ [`GET ${BASE}/catalog`]: () => jsonResponse(200, { data: [] }) });
    renderInWorkspace(<MarketplacePage />);
    expect(await screen.findByText('No modules are available yet.')).toBeInTheDocument();
  });
});
