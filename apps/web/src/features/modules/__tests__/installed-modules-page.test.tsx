/** @jest-environment jsdom */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch } from '@/test/render';
import { apiError, ORG_ID, renderInWorkspace } from '@/test/workspace';

import { InstalledModulesPage } from '../installed-modules-page';
import { configSchema, installation } from './fixtures';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}/modules`;
const list = [
  installation(),
  installation({ moduleKey: 'hr', name: 'HR', status: 'inactive' }),
  installation({ moduleKey: 'pm', name: 'Projects', status: 'failed', failureReason: 'hook failed' }),
];
const routes = (extra: Record<string, () => Response> = {}) => ({
  [`GET ${BASE}`]: () => jsonResponse(200, { data: list }),
  ...extra,
});

describe('InstalledModulesPage', () => {
  it('lists installations with status-specific actions', async () => {
    mockFetch(routes());
    renderInWorkspace(<InstalledModulesPage />);
    expect(await screen.findByText('Install failed')).toBeInTheDocument();
    expect(screen.getByText('hook failed')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Disable CRM' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable HR' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open CRM' })).toHaveAttribute('href', '/o/acme/m/crm');
    expect(screen.queryByRole('link', { name: 'Open HR' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry installing Projects' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Configure Projects' })).toBeNull();
  });

  it('confirms before disabling', async () => {
    const { calls } = mockFetch(
      routes({
        [`POST ${BASE}/crm/deactivate`]: () => jsonResponse(200, { data: installation({ status: 'inactive' }) }),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InstalledModulesPage />);
    await user.click(await screen.findByRole('button', { name: 'Disable CRM' }));
    const dialog = await screen.findByRole('dialog');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    await user.click(within(dialog).getByRole('button', { name: 'Disable module' }));
    await waitFor(() => expect(calls.some((c) => c.url === `${BASE}/crm/deactivate`)).toBe(true));
  });

  it('enables an inactive module', async () => {
    const { calls } = mockFetch(
      routes({ [`POST ${BASE}/hr/activate`]: () => jsonResponse(200, { data: installation({ moduleKey: 'hr' }) }) }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InstalledModulesPage />);
    await user.click(await screen.findByRole('button', { name: 'Enable HR' }));
    await waitFor(() => expect(calls.some((c) => c.url === `${BASE}/hr/activate`)).toBe(true));
  });

  it('explains dependency conflicts when disabling fails', async () => {
    mockFetch(
      routes({
        [`POST ${BASE}/crm/deactivate`]: () =>
          jsonResponse(409, {
            error: { ...apiError('CONFLICT').error, meta: { rule: 'active_dependents', modules: 'reports' } },
          }),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InstalledModulesPage />);
    await user.click(await screen.findByRole('button', { name: 'Disable CRM' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Disable module' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Other active modules depend on “CRM”: reports');
  });

  it('uninstalls after confirmation sending confirm: true', async () => {
    const { calls } = mockFetch(
      routes({ [`DELETE ${BASE}/crm`]: () => jsonResponse(202, { data: installation({ status: 'uninstalling' }) }) }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InstalledModulesPage />);
    await user.click(await screen.findByRole('button', { name: 'Uninstall CRM' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Uninstall module' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')?.body).toEqual({ confirm: true }));
  });

  it('opens the configuration form generated from the manifest schema', async () => {
    mockFetch(
      routes({
        [`GET ${BASE}/crm/configuration`]: () =>
          jsonResponse(200, { data: { values: { title: 'Sales' }, schema: configSchema } }),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InstalledModulesPage />);
    await user.click(await screen.findByRole('button', { name: 'Configure CRM' }));
    expect(await screen.findByLabelText(/Display title/)).toHaveValue('Sales');
  });

  it('only offers read actions with modules.read', async () => {
    mockFetch(routes());
    renderInWorkspace(<InstalledModulesPage />, { permissions: ['modules.read'] });
    expect(await screen.findByRole('button', { name: 'Configure CRM' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Disable CRM' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Uninstall CRM' })).toBeNull();
  });

  it('shows the empty and error states', async () => {
    mockFetch({ [`GET ${BASE}`]: () => jsonResponse(200, { data: [] }) });
    const { unmount } = renderInWorkspace(<InstalledModulesPage />);
    expect(await screen.findByText('No modules installed yet.')).toBeInTheDocument();
    unmount();
    mockFetch({ [`GET ${BASE}`]: () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderInWorkspace(<InstalledModulesPage />);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
  });
});
