/** @jest-environment jsdom */
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch } from '@/test/render';
import { apiError, ORG_ID, organizationContext, renderInWorkspace } from '@/test/workspace';

import { AuditLogsPage } from '../audit-logs-page';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}/audit-logs`;
const entry = (id: string, action: string) => ({
  id,
  organizationId: ORG_ID,
  actorType: 'user',
  actorUserId: 'actor-1',
  actorMembershipId: null,
  action,
  outcome: 'success',
  resourceType: 'member',
  resourceId: 'res-1',
  metadata: { note: 'hello-detail' },
  ipAddress: null,
  userAgent: null,
  requestId: null,
  createdAt: '2026-12-01T10:00:00.000Z',
});
const cursorPage = (items: unknown[], nextCursor: string | null) =>
  jsonResponse(200, { data: items, meta: { pagination: { type: 'cursor', limit: 25, nextCursor } } });

describe('AuditLogsPage', () => {
  it('applies the action prefix filter, loads more and opens the detail drawer', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}`]: () => {
        const last = calls[calls.length - 1]!.url;
        if (last.includes('cursor=c1')) return cursorPage([entry('e2', 'member.removed')], null);
        if (last.includes('action=billing')) return cursorPage([entry('e3', 'billing.plan_changed')], null);
        return cursorPage([entry('e1', 'member.invited')], 'c1');
      },
    });
    renderInWorkspace(<AuditLogsPage />, { permissions: ['audit.read'] });
    expect(await screen.findByText('member.invited')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('member.removed')).toBeInTheDocument();
    expect(calls.some((c) => c.url.includes('cursor=c1'))).toBe(true);

    await userEvent.type(screen.getByLabelText('Action prefix'), 'billing.');
    await userEvent.click(screen.getByRole('button', { name: 'Apply filters' }));
    expect(await screen.findByText('billing.plan_changed')).toBeInTheDocument();
    expect(calls.some((c) => decodeURIComponent(c.url).includes('action=billing.*'))).toBe(true);
    expect(screen.queryByText('member.invited')).not.toBeInTheDocument();

    await userEvent.click(screen.getByText('billing.plan_changed'));
    expect(await screen.findByTestId('audit-detail')).toHaveTextContent('hello-detail');
  });

  it('hides export when the plan lacks flag.audit_export', async () => {
    mockFetch({ [`GET ${BASE}`]: () => cursorPage([entry('e1', 'member.invited')], null) });
    const context = organizationContext(['audit.read']);
    context.entitlements = {
      organizationId: ORG_ID,
      version: 1,
      computedAt: '2026-12-01T00:00:00.000Z',
      planKey: 'free',
      source: 'subscription',
      readOnly: false,
      features: { 'flag.audit_export': { type: 'boolean', enabled: false, limit: null } },
      meterPeriods: {},
    };
    // snapshot is provided through the test helper's permissions only; build the provider directly
    const { WorkspaceContext } = await import('@/features/workspace/workspace-context');
    const { renderWithProviders } = await import('@/test/render');
    const { myOrganization } = await import('@/test/workspace');
    renderWithProviders(
      <WorkspaceContext.Provider value={{ organization: myOrganization(), context }}>
        <AuditLogsPage />
      </WorkspaceContext.Provider>,
    );
    expect(await screen.findByText('member.invited')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Export CSV' })).not.toBeInTheDocument();
  });

  it('handles 403 ENTITLEMENT_REQUIRED from the export gracefully (unknown entitlement)', async () => {
    mockFetch({
      [`GET ${BASE}`]: () => cursorPage([entry('e1', 'member.invited')], null),
      [`POST ${BASE}/exports`]: () => jsonResponse(403, apiError('ENTITLEMENT_REQUIRED')),
    });
    renderInWorkspace(<AuditLogsPage />, { permissions: ['audit.read'] });
    await userEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('does not include this feature');
  });

  it('polls an export and links the download once completed', async () => {
    const exp = {
      id: 'x1',
      status: 'pending',
      format: 'csv',
      filters: {},
      rowCount: null,
      createdAt: '',
      completedAt: null,
      downloadPath: null,
    };
    mockFetch({
      [`GET ${BASE}`]: () => cursorPage([], null),
      [`POST ${BASE}/exports`]: () => jsonResponse(202, { data: exp }),
      [`GET ${BASE}/exports/x1`]: () => jsonResponse(200, { data: { ...exp, status: 'completed', rowCount: 3 } }),
    });
    renderInWorkspace(<AuditLogsPage />, { permissions: ['audit.read'] });
    await userEvent.click(await screen.findByRole('button', { name: 'Export CSV' }));
    const link = await screen.findByRole('link', { name: /Download export/ });
    await waitFor(() => expect(link).toHaveAttribute('href', `${BASE}/exports/x1/download`));
  });
});
