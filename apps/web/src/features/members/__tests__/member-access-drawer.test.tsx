/** @jest-environment jsdom */
import type { EffectivePermissions, MemberDetail } from '@nexuscore/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch } from '@/test/render';
import { apiError, ORG_ID, pageOf, renderInWorkspace, SELF_MEMBERSHIP_ID } from '@/test/workspace';

import { EffectivePermissionsView, MemberAccessDrawer } from '../member-access-drawer';

jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}`;
const BOB_ID = '33333333-3333-4333-8333-333333333333';
const SUPPORT_ID = '44444444-4444-4444-8444-444444444444';

const bob: MemberDetail = {
  id: BOB_ID,
  user: { id: 'u2', name: 'Bob Builder', email: 'bob@example.test', image: null },
  status: 'active',
  joinedAt: '2026-12-02T10:00:00.000Z',
  roles: [
    {
      id: 'a2',
      role: { id: 'r-member', key: 'member', name: 'Member', isSystem: true },
      scope: { type: 'organization', id: ORG_ID },
      assignedById: 'u1',
      assignedAt: '2026-12-02T10:00:00.000Z',
    },
  ],
  invitedById: 'u1',
  suspendedAt: null,
  removedAt: null,
  overrides: [],
};

const catalog = [
  { key: 'members.read', description: 'List members', group: 'Members', moduleKey: null, scopableResourceTypes: [] },
  { key: 'roles.read', description: 'View roles', group: 'Access', moduleKey: null, scopableResourceTypes: [] },
];
const roles = pageOf([
  { id: 'r-owner', key: 'owner', name: 'Owner', description: null, isSystem: true, permissionKeys: [], memberCount: 1 },
  {
    id: 'r-member',
    key: 'member',
    name: 'Member',
    description: null,
    isSystem: true,
    permissionKeys: [],
    memberCount: 1,
  },
  {
    id: SUPPORT_ID,
    key: 'support',
    name: 'Support',
    description: null,
    isSystem: false,
    permissionKeys: ['members.read', 'roles.read'],
    memberCount: 0,
  },
]);

const routes = (extra: Record<string, () => Response> = {}) => ({
  [`GET ${BASE}/members/${BOB_ID}`]: () => jsonResponse(200, { data: bob }),
  [`GET ${BASE}/roles`]: () => jsonResponse(200, roles),
  [`GET ${BASE}/permissions`]: () => jsonResponse(200, { data: catalog }),
  ...extra,
});

async function chooseOption(user: ReturnType<typeof userEvent.setup>, label: string, option: string) {
  await user.click(screen.getByLabelText(label));
  await user.click(await screen.findByTitle(option));
}

describe('MemberAccessDrawer', () => {
  it('assigns a role', async () => {
    const { calls } = mockFetch(
      routes({
        [`POST ${BASE}/members/${BOB_ID}/roles`]: () =>
          jsonResponse(201, {
            data: { id: 'a3', role: { id: SUPPORT_ID }, scope: { type: 'organization', id: ORG_ID } },
          }),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MemberAccessDrawer membershipId={BOB_ID} onClose={jest.fn()} />);
    expect(await screen.findByText('Access · Bob Builder')).toBeInTheDocument();
    await chooseOption(user, 'Role', 'Support');
    await user.click(screen.getByRole('button', { name: 'Assign role' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ roleId: SUPPORT_ID }));
    expect(await screen.findByText('Role assigned.')).toBeInTheDocument();
  });

  it('surfaces PRIVILEGE_ESCALATION with the permission', async () => {
    mockFetch(
      routes({
        [`POST ${BASE}/members/${BOB_ID}/roles`]: () =>
          jsonResponse(422, apiError('PRIVILEGE_ESCALATION', { permission: 'billing.manage' })),
      }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MemberAccessDrawer membershipId={BOB_ID} onClose={jest.fn()} />);
    await screen.findByText('Access · Bob Builder');
    await chooseOption(user, 'Role', 'Support');
    await user.click(screen.getByRole('button', { name: 'Assign role' }));
    expect(await screen.findByText(/cannot grant “billing.manage”/)).toBeInTheDocument();
  });

  it('saves a deny override with expiry', async () => {
    const { calls } = mockFetch(
      routes({ [`PUT ${BASE}/members/${BOB_ID}/overrides`]: () => jsonResponse(200, { data: {} }) }),
    );
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MemberAccessDrawer membershipId={BOB_ID} onClose={jest.fn()} />);
    await screen.findByText('Access · Bob Builder');
    await user.click(screen.getByRole('tab', { name: 'Overrides' }));
    await chooseOption(user, 'Permission', 'roles.read — View roles');
    await user.type(screen.getByLabelText('Expires (optional)'), '2030-01-02T03:04');
    await user.type(screen.getByLabelText('Reason (optional)'), 'temporary');
    await user.click(screen.getByRole('button', { name: 'Save override' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toBeDefined());
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({
      permissionKey: 'roles.read',
      effect: 'deny',
      reason: 'temporary',
      expiresAt: new Date('2030-01-02T03:04').toISOString(),
    });
  });

  it('is read-only for the caller’s own membership and without roles.assign', async () => {
    mockFetch({
      ...routes(),
      [`GET ${BASE}/members/${SELF_MEMBERSHIP_ID}`]: () =>
        jsonResponse(200, { data: { ...bob, id: SELF_MEMBERSHIP_ID } }),
    });
    renderInWorkspace(<MemberAccessDrawer membershipId={SELF_MEMBERSHIP_ID} onClose={jest.fn()} />);
    expect(await screen.findByText('You cannot change your own access.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign role' })).toBeNull();
  });
});

describe('EffectivePermissionsView', () => {
  it('explains grants and denies with their sources', () => {
    const data: EffectivePermissions = {
      membershipId: BOB_ID,
      permissions: ['members.read'],
      scopedGrants: [],
      scopedDenies: [],
      sources: [
        {
          permission: 'members.read',
          effect: 'allow',
          kind: 'role',
          sourceId: 'r-member',
          sourceName: 'Member',
          scope: { type: 'organization', id: ORG_ID },
        },
        {
          permission: 'roles.read',
          effect: 'deny',
          kind: 'override',
          sourceId: 'o1',
          sourceName: 'Direct override',
          scope: { type: 'organization', id: ORG_ID },
          expiresAt: '2030-01-01T00:00:00.000Z',
        },
      ],
    };
    renderInWorkspace(<EffectivePermissionsView data={data} />);
    expect(screen.getByTestId('effective-permissions')).toHaveTextContent('members.read');
    expect(screen.getByText('Role: Member')).toBeInTheDocument();
    expect(screen.getByText('Override: Direct override')).toBeInTheDocument();
    expect(screen.getByText('deny')).toBeInTheDocument();
  });
});
