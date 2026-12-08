/** @jest-environment jsdom */
import type { Role } from '@nexuscore/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch } from '@/test/render';
import { apiError, memberRole, ORG_ID, pageOf, renderInWorkspace } from '@/test/workspace';

import { RolesPage } from '../roles-page';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}`;
const SUPPORT_ID = '44444444-4444-4444-8444-444444444444';
const roles: Role[] = [
  {
    id: 'r-member',
    key: 'member',
    name: 'Member',
    description: 'Basic access',
    isSystem: true,
    permissionKeys: ['members.read', 'organization.read'],
    memberCount: 3,
  },
  {
    id: SUPPORT_ID,
    key: 'support',
    name: 'Support',
    description: null,
    isSystem: false,
    permissionKeys: ['members.read'],
    memberCount: 1,
  },
];
const catalog = [
  {
    key: 'organization.read',
    description: 'View org',
    group: 'Organization',
    moduleKey: null,
    scopableResourceTypes: [],
  },
  { key: 'members.read', description: 'List members', group: 'Members', moduleKey: null, scopableResourceTypes: [] },
  { key: 'roles.read', description: 'View roles', group: 'Access', moduleKey: null, scopableResourceTypes: [] },
];
const routes = (extra: Record<string, () => Response> = {}) => ({
  [`GET ${BASE}/roles`]: () => jsonResponse(200, pageOf(roles)),
  [`GET ${BASE}/permissions`]: () => jsonResponse(200, { data: catalog }),
  ...extra,
});

describe('RolesPage', () => {
  it('shows system roles read-only', async () => {
    mockFetch(routes());
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<RolesPage />);
    await user.click(await screen.findByRole('button', { name: 'View role Member' }));
    expect(screen.queryByRole('button', { name: 'Delete role Member' })).toBeNull();
    expect(await screen.findByText('System role')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'members.read' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull();
  });

  it('creates a custom role with permissions from the matrix', async () => {
    const { calls } = mockFetch(
      routes({
        [`POST ${BASE}/roles`]: () => jsonResponse(201, { data: { ...roles[1], id: 'new', name: 'Auditor' } }),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<RolesPage />);
    const create = await screen.findByRole('button', { name: 'Create role' });
    await waitFor(() => expect(create).toBeEnabled());
    await user.click(create);
    const drawer = await screen.findByRole('dialog');
    await user.type(within(drawer).getByLabelText('Name'), 'Auditor Team');
    expect(within(drawer).getByLabelText('Key')).toHaveValue('auditor-team');
    await user.click(within(drawer).getByRole('checkbox', { name: 'roles.read' }));
    await user.click(within(drawer).getByRole('button', { name: 'Create role' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toBeDefined());
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
      key: 'auditor-team',
      name: 'Auditor Team',
      permissionKeys: ['roles.read'],
    });
  });

  it('edits a custom role: only changed parts are sent; escalation errors are shown', async () => {
    const { calls } = mockFetch(
      routes({
        [`PUT ${BASE}/roles/${SUPPORT_ID}/permissions`]: () =>
          jsonResponse(422, apiError('PRIVILEGE_ESCALATION', { permission: 'roles.read' })),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<RolesPage />);
    await user.click(await screen.findByRole('button', { name: 'Edit role Support' }));
    const drawer = await screen.findByRole('dialog');
    await user.click(within(drawer).getByRole('checkbox', { name: 'roles.read' }));
    await user.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    expect(await within(drawer).findByText(/cannot grant “roles.read”/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ permissionKeys: ['members.read', 'roles.read'] });
  });

  it('deletes a custom role with reassignment', async () => {
    const { calls } = mockFetch(routes({ [`DELETE ${BASE}/roles/${SUPPORT_ID}`]: () => jsonResponse(204, undefined) }));
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<RolesPage />);
    await user.click(await screen.findByRole('button', { name: 'Delete role Support' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByLabelText('Move assignments to (optional)'));
    await user.click(await screen.findByTitle('Member'));
    await user.click(within(dialog).getByRole('button', { name: 'Delete role' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'DELETE')).toBeDefined());
    expect(calls.find((c) => c.method === 'DELETE')!.url).toContain('reassignToRoleId=r-member');
  });

  it('without roles.manage: no create / edit / delete', async () => {
    mockFetch(routes());
    renderInWorkspace(<RolesPage />, { permissions: ['roles.read'], roles: [memberRole] });
    expect(await screen.findByText('Support')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create role' })).toBeNull();
    expect(screen.getByRole('button', { name: 'View role Support' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete role Support' })).toBeNull();
  });
});
