/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { ORG_ID, renderInWorkspace } from '@/test/workspace';

import { OrganizationSettingsPage } from '../org-settings-page';
import { PersonalSettingsPage } from '../personal-settings-page';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const ORG = `/api/v1/orgs/${ORG_ID}/settings`;
const orgSettings = { 'general.locale': 'en', 'general.timezone': 'UTC', 'security.require_2fa': false };

describe('OrganizationSettingsPage', () => {
  it('is read-only without settings.manage', async () => {
    mockFetch({ [`GET ${ORG}`]: () => jsonResponse(200, { data: orgSettings }) });
    renderInWorkspace(<OrganizationSettingsPage />, { permissions: ['settings.read'] });
    expect(await screen.findByText('Require two-factor authentication')).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save settings' })).not.toBeInTheDocument();
    expect(screen.getByText(/Enforcement coming soon/)).toBeInTheDocument();
  });

  it('PATCHes only the changed keys with settings.manage', async () => {
    const { calls } = mockFetch({
      [`GET ${ORG}`]: () => jsonResponse(200, { data: orgSettings }),
      [`PATCH ${ORG}`]: () => jsonResponse(200, { data: { ...orgSettings, 'security.require_2fa': true } }),
    });
    renderInWorkspace(<OrganizationSettingsPage />, { permissions: ['settings.read', 'settings.manage'] });
    await userEvent.click(await screen.findByRole('switch'));
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ 'security.require_2fa': true }),
    );
  });
});

describe('PersonalSettingsPage', () => {
  it('toggling a notification preference sends PUT', async () => {
    const prefs = [
      { type: 'billing.payment_failed', channel: 'in_app', enabled: true, label: 'Payment failed' },
      { type: 'billing.payment_failed', channel: 'email', enabled: true, label: 'Payment failed' },
    ];
    const { calls } = mockFetch({
      'GET /api/v1/me/settings': () => jsonResponse(200, { data: { locale: 'en', 'ui.theme': 'system' } }),
      'GET /api/v1/me/notification-preferences': () => jsonResponse(200, { data: prefs }),
      'PUT /api/v1/me/notification-preferences': () =>
        jsonResponse(200, { data: [{ ...prefs[0], enabled: false }, prefs[1]] }),
    });
    renderWithProviders(<PersonalSettingsPage />);
    await userEvent.click(await screen.findByRole('switch', { name: 'Payment failed email' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
        preferences: [{ type: 'billing.payment_failed', channel: 'email', enabled: false }],
      }),
    );
  });
});
