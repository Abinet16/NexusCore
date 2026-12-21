/** @jest-environment jsdom */
import type { QueryClient } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import { configureAxe, toHaveNoViolations } from 'jest-axe';

import { AuthShell } from '@/components/shells/auth-shell';
import { DashboardShell } from '@/components/shells/dashboard-shell';
import { AdminPaymentsPage } from '@/features/admin/payments-page';
import { PlatformAccessContext, accessForRole } from '@/features/admin/access';
import { LoginForm } from '@/features/auth/login-form';
import { BillingPage } from '@/features/billing/billing-page';
import { MembersPage } from '@/features/members/members-page';
import { MarketplacePage } from '@/features/modules/marketplace-page';
import { OrganizationOverview } from '@/features/workspace/organization-overview';
import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { ORG_ID, pageOf, renderInWorkspace, apiError } from '@/test/workspace';

import { catalogModule } from '@/features/modules/__tests__/fixtures';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

expect.extend(toHaveNoViolations);

/**
 * Automated axe-core checks (WCAG A/AA rules that jsdom can evaluate: names, labels, roles, ARIA validity,
 * heading structure). Colour contrast needs real layout and is not evaluated here. Pages are rendered inside
 * a <main> as the shells do, so the page-level landmark rules stay on.
 */
const axe = configureAxe({ rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });

const o = `/api/v1/orgs/${ORG_ID}`;
const empty = () => jsonResponse(200, pageOf([]));
const inMain = (ui: React.ReactElement) => <main>{ui}</main>;

async function expectNoViolations(container: HTMLElement, queryClient?: QueryClient) {
  // let every request settle so loading skeletons are not what gets audited (and no late state updates)
  if (queryClient) await waitFor(() => expect(queryClient.isFetching()).toBe(0));
  expect(await axe(container)).toHaveNoViolations();
}

describe('accessibility (axe)', () => {
  it('sign-in page', async () => {
    const { container, queryClient } = renderWithProviders(
      <AuthShell>
        <LoginForm />
      </AuthShell>,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Sign in' })).toBeInTheDocument();
    await expectNoViolations(container, queryClient);
  });

  it('organization dashboard', async () => {
    mockFetch({
      [`GET ${o}/billing/subscription`]: () => jsonResponse(404, apiError('NOT_FOUND')),
      [`GET ${o}/billing/usage`]: () => jsonResponse(200, { data: [] }),
      [`GET ${o}/members`]: empty,
      [`GET ${o}/billing/invoices`]: empty,
      [`GET ${o}/audit-logs`]: () =>
        jsonResponse(200, { data: [], meta: { pagination: { type: 'cursor', nextCursor: null } } }),
    });
    const { container, queryClient } = renderInWorkspace(inMain(<OrganizationOverview />), {
      permissions: ['billing.read', 'members.read', 'modules.read', 'audit.read'],
    });
    expect(await screen.findByText('No members yet')).toBeInTheDocument();
    await expectNoViolations(container, queryClient);
  });

  it('billing page', async () => {
    mockFetch({
      [`GET ${o}/billing/usage`]: () => jsonResponse(200, { data: [] }),
      [`GET ${o}/billing/usage/records`]: () =>
        jsonResponse(200, { data: [], meta: { pagination: { type: 'cursor', limit: 10, nextCursor: null } } }),
      [`GET ${o}/billing/subscription`]: () => jsonResponse(404, apiError('NOT_FOUND')),
      [`GET ${o}/billing/plans`]: () => jsonResponse(200, { data: [] }),
      [`GET ${o}/billing/invoices`]: empty,
    });
    const { container, queryClient } = renderInWorkspace(inMain(<BillingPage />), { permissions: ['billing.read'] });
    expect(await screen.findByRole('heading', { level: 1, name: 'Billing' })).toBeInTheDocument();
    await expectNoViolations(container, queryClient);
  });

  it('members page', async () => {
    mockFetch({
      [`GET ${o}/members`]: () =>
        jsonResponse(
          200,
          pageOf([
            {
              id: 'm2',
              user: { id: 'u2', name: 'Bob Builder', email: 'bob@example.test', image: null },
              status: 'active',
              joinedAt: '2026-12-02T10:00:00.000Z',
              roles: [],
            },
          ]),
        ),
      [`GET ${o}/roles`]: empty,
    });
    const { container, queryClient } = renderInWorkspace(inMain(<MembersPage />));
    expect(await screen.findByText('Bob Builder')).toBeInTheDocument();
    await expectNoViolations(container, queryClient);
  });

  it('marketplace', async () => {
    mockFetch({ [`GET ${o}/modules/catalog`]: () => jsonResponse(200, { data: [catalogModule()] }) });
    const { container, queryClient } = renderInWorkspace(inMain(<MarketplacePage />));
    expect(await screen.findByText('Customer relationships')).toBeInTheDocument();
    await expectNoViolations(container, queryClient);
  });

  it('admin list page (payments)', async () => {
    mockFetch({ 'GET /api/v1/admin/billing/payments': empty });
    const { container, queryClient } = renderWithProviders(
      inMain(
        <PlatformAccessContext.Provider value={accessForRole('platform_admin')}>
          <AdminPaymentsPage />
        </PlatformAccessContext.Provider>,
      ),
    );
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument();
    await expectNoViolations(container, queryClient);
  });

  it('dashboard shell has navigation + main landmarks and a skip link', async () => {
    const { container, queryClient } = renderWithProviders(
      <DashboardShell title="Workspace" sider={<a href="/x">Item</a>}>
        <h1>Page</h1>
      </DashboardShell>,
    );
    expect(screen.getByRole('navigation', { name: 'Workspace' })).toBeInTheDocument();
    expect(screen.getAllByRole('main')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Skip to main content' })).toHaveAttribute('href', '#main-content');
    await expectNoViolations(container, queryClient);
  });
});
