/** @jest-environment jsdom */
import { DashboardsPage, ReportingWidget } from '@nexuscore/module-reporting-analytics/web';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { apiError, myOrganization, ORG_ID, organizationContext, renderInWorkspace } from '@/test/workspace';

import { DashboardWidgets } from '../../workspace/dashboard-widgets';
import { WorkspaceContext } from '../../workspace/workspace-context';
import { MODULE_VIEWS } from '../module-registry';
import { MODULE_WIDGETS } from '../widget-registry';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const M = `/api/v1/orgs/${ORG_ID}/m/reporting-analytics`;
const RA = {
  read: ['reporting-analytics.dashboards.read'],
  all: [
    'reporting-analytics.dashboards.read',
    'reporting-analytics.dashboards.manage',
    'reporting-analytics.exports.create',
  ],
};
const overview = (over: Record<string, unknown> = {}) => ({
  range: { from: '2026-11-22T00:00:00.000Z', to: '2026-12-22T00:00:00.000Z', days: 30 },
  advanced: false,
  members: {
    total: 4,
    active: 3,
    suspended: 1,
    growth: [
      { date: '2026-12-20', joined: 1, total: 3 },
      { date: '2026-12-21', joined: 1, total: 4 },
    ],
  },
  activity: {
    total: 7,
    byDay: [
      { date: '2026-12-20', count: 3 },
      { date: '2026-12-21', count: 4 },
    ],
    byAction: [{ action: 'members.invited', count: 5 }],
  },
  usage: [{ key: 'limit.members', name: 'Members', limit: 10, used: 4, percent: 40 }],
  ...over,
});
const report = (over = {}) => ({
  id: 'r1',
  name: 'Weekly',
  kind: 'activity',
  rangeDays: 7,
  createdById: 'u1',
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const pageProps = (permissions: string[]): Parameters<typeof DashboardsPage>[0] => ({
  organizationId: ORG_ID,
  orgSlug: 'acme',
  moduleKey: 'reporting-analytics',
  path: ['dashboards'],
  params: {},
  permissions,
});

describe('web registration', () => {
  it('registers its view and widget in the module registries', () => {
    expect(MODULE_VIEWS['reporting-analytics']).toBeDefined();
    expect(MODULE_WIDGETS['reporting-analytics']).toEqual([
      expect.objectContaining({ key: 'overview', requiredPermissions: ['reporting-analytics.dashboards.read'] }),
    ]);
  });

  it('the host view routes /dashboards and 403s without dashboards.read', async () => {
    const View = MODULE_VIEWS['reporting-analytics']!;
    mockFetch({
      [`GET ${M}/overview`]: () => jsonResponse(200, { data: overview() }),
      [`GET ${M}/reports`]: () => jsonResponse(200, { data: [] }),
    });
    const ok = renderInWorkspace(
      <View orgId={ORG_ID} orgSlug="acme" moduleKey="reporting-analytics" path={['dashboards']} />,
      { permissions: RA.read },
    );
    expect(await screen.findByText('Top activity')).toBeInTheDocument();
    ok.unmount();
    renderInWorkspace(<View orgId={ORG_ID} orgSlug="acme" moduleKey="reporting-analytics" path={['dashboards']} />, {
      permissions: [],
    });
    expect(screen.getByText('Not allowed')).toBeInTheDocument();
  });
});

describe('DashboardsPage', () => {
  it('renders members, activity and plan usage; a plain reader has no save/export controls', async () => {
    mockFetch({
      [`GET ${M}/overview`]: () => jsonResponse(200, { data: overview({ advanced: true }) }),
      [`GET ${M}/reports`]: () => jsonResponse(200, { data: [report()] }),
    });
    renderInWorkspace(<DashboardsPage {...pageProps(RA.read)} />, { permissions: RA.read });
    expect(await screen.findByText('members.invited')).toBeInTheDocument();
    expect(screen.getByText('Activity (30 days)').closest('.ant-statistic')).toHaveTextContent('7');
    expect(within(screen.getByRole('list', { name: 'Plan usage' })).getByText('4 / 10')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Activity per day: 7 in total/ })).toBeInTheDocument();
    expect(await screen.findByText('Weekly')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Export/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save report/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('without advanced reporting: upgrade hint, ranges over 30 days and CSV export disabled', async () => {
    mockFetch({
      [`GET ${M}/overview`]: () => jsonResponse(200, { data: overview({ advanced: false }) }),
      [`GET ${M}/reports`]: () => jsonResponse(200, { data: [] }),
    });
    renderInWorkspace(<DashboardsPage {...pageProps(RA.all)} />, { permissions: RA.all });
    expect(await screen.findByText('Advanced reporting is not part of your plan')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '90d' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: '14d' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export activity CSV' })).toBeDisabled();
  });

  it('shows the upgrade message when the API answers ENTITLEMENT_REQUIRED for the flag', async () => {
    mockFetch({
      [`GET ${M}/overview`]: () =>
        jsonResponse(403, apiError('ENTITLEMENT_REQUIRED', { feature: 'flag.advanced_reporting' })),
      [`GET ${M}/reports`]: () => jsonResponse(200, { data: [] }),
    });
    renderInWorkspace(<DashboardsPage {...pageProps(RA.all)} />, { permissions: RA.all });
    expect(await screen.findByRole('alert')).toHaveTextContent('Advanced reporting is not included in your plan');
    expect(screen.getByRole('button', { name: 'Use 30 days' })).toBeInTheDocument();
  });

  it('shows an error with retry when the overview fails', async () => {
    mockFetch({
      [`GET ${M}/overview`]: () => jsonResponse(500, apiError('INTERNAL_ERROR')),
      [`GET ${M}/reports`]: () => jsonResponse(200, { data: [] }),
    });
    renderInWorkspace(<DashboardsPage {...pageProps(RA.read)} />, { permissions: RA.read });
    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('saves a report (POST with the current range) and deletes one', async () => {
    let items = [report()];
    const { calls } = mockFetch({
      [`GET ${M}/overview`]: () => jsonResponse(200, { data: overview({ advanced: true }) }),
      [`GET ${M}/reports`]: () => jsonResponse(200, { data: items }),
      [`POST ${M}/reports`]: () => {
        items = [...items, report({ id: 'r2', name: 'Monthly', kind: 'members', rangeDays: 30 })];
        return jsonResponse(201, { data: items[1] });
      },
      [`DELETE ${M}/reports/r1`]: () => {
        items = items.filter((r) => r.id !== 'r1');
        return {
          ok: true,
          status: 204,
          headers: { get: () => null },
          json: async () => undefined,
        } as unknown as Response;
      },
    });
    const user = userEvent.setup();
    renderInWorkspace(<DashboardsPage {...pageProps(RA.all)} />, { permissions: RA.all });
    await screen.findByText('Weekly');
    await user.type(screen.getByLabelText('Report name'), 'Monthly');
    await user.click(screen.getByRole('button', { name: 'Save report (30d)' }));
    expect(await screen.findByText('Monthly')).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Monthly', kind: 'activity', rangeDays: 30 });

    await user.click(screen.getAllByRole('button', { name: 'Delete' })[0]!); // row of Weekly (r1)
    await waitFor(() => expect(document.querySelector('.ant-popconfirm .ant-btn-primary')).not.toBeNull());
    await user.click(document.querySelector('.ant-popconfirm .ant-btn-primary')!);
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
  });

  it('exports a CSV through an authenticated fetch and a download link', async () => {
    const createObjectURL = jest.fn(() => 'blob:x');
    Object.assign(URL, { createObjectURL, revokeObjectURL: jest.fn() });
    const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const { calls } = mockFetch({
      [`GET ${M}/overview`]: () => jsonResponse(200, { data: overview({ advanced: true }) }),
      [`GET ${M}/reports`]: () => jsonResponse(200, { data: [] }),
      [`GET ${M}/export`]: () =>
        ({
          ok: true,
          status: 200,
          headers: { get: () => 'attachment; filename="usage-report-30d.csv"' },
          blob: async () => new Blob(['section,label,value,limit']),
        }) as unknown as Response,
    });
    const user = userEvent.setup();
    renderInWorkspace(<DashboardsPage {...pageProps(RA.all)} />, { permissions: RA.all });
    await user.click(await screen.findByRole('button', { name: 'Export plan usage CSV' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(calls.find((c) => c.url.includes('/export'))?.url).toBe(`${M}/export?kind=usage&days=30`);
    click.mockRestore();
  });
});

describe('dashboard widget', () => {
  it('renders the 7-day figures', async () => {
    mockFetch({ [`GET ${M}/overview`]: () => jsonResponse(200, { data: overview() }) });
    renderInWorkspace(<ReportingWidget orgId={ORG_ID} orgSlug="acme" moduleKey="reporting-analytics" />, {
      permissions: RA.read,
    });
    expect((await screen.findByText('Members')).closest('.ant-statistic')).toHaveTextContent('4');
    expect(screen.getByRole('link', { name: 'Open reports' })).toHaveAttribute(
      'href',
      '/o/acme/m/reporting-analytics/dashboards',
    );
  });

  it('is isolated: an unavailable API gives a notice, not a crash', async () => {
    mockFetch({ [`GET ${M}/overview`]: () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderInWorkspace(<ReportingWidget orgId={ORG_ID} orgSlug="acme" moduleKey="reporting-analytics" />, {
      permissions: RA.read,
    });
    expect(await screen.findByRole('alert', {}, { timeout: 5000 })).toHaveTextContent('unavailable');
  });

  it('shows on the organization dashboard only for an active module and with the permission', async () => {
    mockFetch({ [`GET ${M}/overview`]: () => jsonResponse(200, { data: overview() }) });
    const withModule = (status: 'active' | 'inactive', permissions: readonly string[]) =>
      renderWithProviders(
        <WorkspaceContext.Provider
          value={{
            organization: myOrganization(),
            context: {
              ...organizationContext(permissions),
              modules: [{ key: 'reporting-analytics', name: 'Reporting & Analytics', version: '1.0.0', status }],
            },
          }}
        >
          <DashboardWidgets />
        </WorkspaceContext.Provider>,
      );
    const inactive = withModule('inactive', RA.read);
    expect(screen.queryByTestId('dashboard-widgets')).not.toBeInTheDocument();
    inactive.unmount();
    const denied = withModule('active', []);
    expect(screen.queryByTestId('dashboard-widgets')).not.toBeInTheDocument();
    denied.unmount();
    withModule('active', RA.read);
    expect(await screen.findByTestId('widget-reporting-analytics-overview')).toBeInTheDocument();
  });
});
