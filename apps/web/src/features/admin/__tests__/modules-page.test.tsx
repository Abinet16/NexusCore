/** @jest-environment jsdom */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { AdminModulesPage } from '../modules-page';
import { jsonResponse, mockFetch, renderAsPlatform } from './admin-test-utils';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const mod = {
  key: 'crm',
  name: 'CRM',
  description: 'Customers',
  category: null,
  status: 'ACTIVE',
  platformEnabled: true,
  isFirstParty: true,
  latestVersion: '1.2.0',
  versions: ['1.2.0'],
  permissionCount: 3,
  installationCount: 7,
  updatedAt: '2026-12-01T10:00:00.000Z',
};
const LIST = 'GET /api/v1/admin/modules';

describe('AdminModulesPage', () => {
  it('switches the platform status after confirmation (platform admin)', async () => {
    const { calls } = mockFetch({
      [LIST]: () => jsonResponse(200, { data: [mod] }),
      'PATCH /api/v1/admin/modules/crm': () => jsonResponse(200, { data: { key: 'crm', status: 'DISABLED' } }),
    });
    renderAsPlatform(<AdminModulesPage />);
    expect(await screen.findByText('CRM')).toBeInTheDocument();
    const group = screen.getByRole('radiogroup', { name: 'Status of CRM' });
    expect(within(group).getByRole('radio', { name: 'active' })).toBeChecked();

    await userEvent.click(within(group).getByText('disabled'));
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Set disabled' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'disabled' }));
  });

  it('shows a read-only status to platform support', async () => {
    mockFetch({ [LIST]: () => jsonResponse(200, { data: [mod] }) });
    renderAsPlatform(<AdminModulesPage />, 'platform_support');
    expect(await screen.findByText('CRM')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.getByText('active')).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    mockFetch({ [LIST]: () => jsonResponse(200, { data: [] }) });
    renderAsPlatform(<AdminModulesPage />);
    expect(await screen.findByText('No modules are registered.')).toBeInTheDocument();
  });
});
