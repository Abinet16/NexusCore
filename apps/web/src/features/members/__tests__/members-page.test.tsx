/** @jest-environment jsdom */
import type { Member } from '@nexuscore/contracts';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { router } from '@/test/next-navigation';
import { jsonResponse, mockFetch } from '@/test/render';
import {
  ALL_CORE,
  apiError,
  memberRole,
  ORG_ID,
  pageOf,
  renderInWorkspace,
  SELF_MEMBERSHIP_ID,
} from '@/test/workspace';

import { MembersPage } from '../members-page';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}`;
const BOB_ID = '33333333-3333-4333-8333-333333333333';

const self: Member = {
  id: SELF_MEMBERSHIP_ID,
  user: { id: 'u1', name: 'Olivia Owner', email: 'olivia@example.test', image: null },
  status: 'active',
  joinedAt: '2026-12-01T10:00:00.000Z',
  roles: [
    {
      id: 'a1',
      role: { id: 'r-owner', key: 'owner', name: 'Owner', isSystem: true },
      scope: { type: 'organization', id: ORG_ID },
      assignedById: null,
      assignedAt: '2026-12-01T10:00:00.000Z',
    },
  ],
};
const bob: Member = {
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
};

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
]);

const row = (name: string) => screen.getByText(name).closest('tr')!;

describe('MembersPage', () => {
  beforeEach(() => jest.clearAllMocks());

  it('lists members and offers status actions to an owner, never on their own row', async () => {
    mockFetch({
      [`GET ${BASE}/members`]: () => jsonResponse(200, pageOf([self, bob])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, roles),
    });
    renderInWorkspace(<MembersPage />);
    expect(await screen.findByText('Bob Builder')).toBeInTheDocument();
    expect(within(row('Olivia Owner')).getByText('You')).toBeInTheDocument();
    expect(within(row('Olivia Owner')).queryByRole('button', { name: /Suspend/ })).toBeNull();
    expect(within(row('Bob Builder')).getByRole('button', { name: 'Suspend Bob Builder' })).toBeInTheDocument();
    expect(within(row('Bob Builder')).getByRole('button', { name: 'Remove Bob Builder' })).toBeInTheDocument();
    expect(screen.getByText('2 members')).toBeInTheDocument();
  });

  it('hides actions the caller lacks (member with members.read only)', async () => {
    mockFetch({ [`GET ${BASE}/members`]: () => jsonResponse(200, pageOf([self, bob])) });
    renderInWorkspace(<MembersPage />, { permissions: ['members.read'], roles: [memberRole] });
    expect(await screen.findByText('Bob Builder')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Suspend|Remove|Manage access/ })).toBeNull();
    expect(screen.queryByLabelText('Filter by role')).toBeNull();
    expect(screen.getByRole('button', { name: 'Leave organization' })).toBeInTheDocument();
  });

  it('sends filters to the API', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/members`]: () => jsonResponse(200, pageOf([bob])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, roles),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MembersPage />);
    await screen.findByText('Bob Builder');
    await user.type(screen.getByLabelText('Search members'), 'bob{enter}');
    await waitFor(() => expect(calls.some((c) => c.url.includes('q=bob'))).toBe(true));
    expect(calls.find((c) => c.url.includes('q=bob'))!.url).toContain('page=1');
  });

  it('removes a member after confirmation', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/members`]: () => jsonResponse(200, pageOf([self, bob])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, roles),
      [`DELETE ${BASE}/members/${BOB_ID}`]: () => jsonResponse(204, undefined),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MembersPage />, { permissions: ALL_CORE });
    await user.click(await screen.findByRole('button', { name: 'Remove Bob Builder' }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(await screen.findByText('Bob Builder was removed from the organization.')).toBeInTheDocument();
  });

  it('suspends with an optional reason', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/members`]: () => jsonResponse(200, pageOf([self, bob])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, roles),
      [`POST ${BASE}/members/${BOB_ID}/suspend`]: () => jsonResponse(200, { data: { ...bob, status: 'suspended' } }),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MembersPage />);
    await user.click(await screen.findByRole('button', { name: 'Suspend Bob Builder' }));
    await user.type(await screen.findByLabelText('Reason (optional)'), 'On leave');
    await user.click(screen.getByRole('button', { name: 'Suspend' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ reason: 'On leave' }));
  });

  it('surfaces the last-owner rule when leaving', async () => {
    mockFetch({
      [`GET ${BASE}/members`]: () => jsonResponse(200, pageOf([self])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, roles),
      [`POST ${BASE}/leave`]: () => jsonResponse(422, apiError('BUSINESS_RULE_VIOLATION', { rule: 'last_owner' })),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MembersPage />);
    await user.click(await screen.findByRole('button', { name: 'Leave organization' }));
    await user.click(await screen.findByRole('button', { name: 'Leave' }));
    expect(await screen.findByText(/must keep at least one active owner/)).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('leaves the organization and returns to the picker', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/members`]: () => jsonResponse(200, pageOf([self])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, roles),
      [`POST ${BASE}/leave`]: () => jsonResponse(204, undefined),
      'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [] }),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<MembersPage />, { permissions: ['members.read'], roles: [memberRole] });
    await user.click(await screen.findByRole('button', { name: 'Leave organization' }));
    await user.click(await screen.findByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/select-organization'));
    expect(calls.find((c) => c.url.endsWith('/leave'))?.body).toEqual({});
  });
});
