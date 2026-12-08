/** @jest-environment jsdom */
import type { Invitation, Role } from '@nexuscore/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch } from '@/test/render';
import { apiError, memberRole, ORG_ID, pageOf, renderInWorkspace } from '@/test/workspace';

import { invitableRoles, InvitationsPage } from '../invitations-page';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const BASE = `/api/v1/orgs/${ORG_ID}`;
const role = (id: string, key: string, name: string, isSystem = true): Role => ({
  id,
  key,
  name,
  description: null,
  isSystem,
  permissionKeys: [],
  memberCount: 0,
});
const MEMBER_ID = '55555555-5555-4555-8555-555555555555';
const roles = [
  role('r-owner', 'owner', 'Owner'),
  role(MEMBER_ID, 'member', 'Member'),
  role('r-sup', 'support', 'Support', false),
];

const pending: Invitation = {
  id: 'i1',
  email: 'new@example.test',
  status: 'pending',
  roles: [{ id: MEMBER_ID, key: 'member', name: 'Member', isSystem: true }],
  message: null,
  invitedById: 'u1',
  expiresAt: '2030-01-01T00:00:00.000Z',
  createdAt: '2026-12-08T00:00:00.000Z',
  acceptedAt: null,
  revokedAt: null,
};

describe('invitableRoles', () => {
  it('reserves owner for owners and non-member roles for roles.assign', () => {
    expect(invitableRoles(roles, { isOwner: true, canAssign: true }).map((o) => o.disabled)).toEqual([
      false,
      false,
      false,
    ]);
    expect(invitableRoles(roles, { isOwner: false, canAssign: true }).map((o) => o.disabled)).toEqual([
      true,
      false,
      false,
    ]);
    expect(invitableRoles(roles, { isOwner: false, canAssign: false }).map((o) => o.disabled)).toEqual([
      true,
      false,
      true,
    ]);
  });
});

describe('InvitationsPage', () => {
  it('lists pending invitations and sends a new invitation with the member role by default', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/invitations`]: () => jsonResponse(200, pageOf([pending])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, pageOf(roles)),
      [`POST ${BASE}/invitations`]: () =>
        jsonResponse(201, { data: { ...pending, id: 'i2', email: 'ada@example.test' } }),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InvitationsPage />);
    expect(await screen.findByText('new@example.test')).toBeInTheDocument();
    expect(calls[0]!.url).toContain('status=pending');
    const invite = screen.getByRole('button', { name: 'Invite member' });
    await waitFor(() => expect(invite).toBeEnabled());
    await user.click(invite);
    await user.type(await screen.findByLabelText('Email'), 'Ada@Example.test');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toBeDefined());
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ email: 'ada@example.test', roleIds: [MEMBER_ID] });
    expect(await screen.findByText('Invitation sent to ada@example.test.')).toBeInTheDocument();
  });

  it('shows a specific message for a duplicate pending invitation', async () => {
    mockFetch({
      [`GET ${BASE}/invitations`]: () => jsonResponse(200, pageOf([])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, pageOf(roles)),
      [`POST ${BASE}/invitations`]: () => jsonResponse(409, apiError('CONFLICT')),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InvitationsPage />);
    expect(await screen.findByText('No pending invitations.')).toBeInTheDocument();
    const invite = screen.getByRole('button', { name: 'Invite member' });
    await waitFor(() => expect(invite).toBeEnabled());
    await user.click(invite);
    await user.type(await screen.findByLabelText('Email'), 'dup@example.test');
    await user.click(screen.getByRole('button', { name: 'Send invitation' }));
    expect(await screen.findByText('A pending invitation for this email already exists.')).toBeInTheDocument();
  });

  it('resends and revokes pending invitations', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/invitations`]: () => jsonResponse(200, pageOf([pending])),
      [`GET ${BASE}/roles`]: () => jsonResponse(200, pageOf(roles)),
      [`POST ${BASE}/invitations/i1/resend`]: () => jsonResponse(200, { data: pending }),
      [`DELETE ${BASE}/invitations/i1`]: () => jsonResponse(204, undefined),
    });
    const user = userEvent.setup({ delay: null });
    renderInWorkspace(<InvitationsPage />);
    await user.click(await screen.findByRole('button', { name: 'Resend invitation to new@example.test' }));
    expect(await screen.findByText(/The previous link no longer works/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke invitation to new@example.test' }));
    await user.click(await screen.findByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'DELETE')).toBe(true));
    expect(calls.find((c) => c.url.endsWith('/resend'))!.body).toEqual({});
  });

  it('is read-only without members.create', async () => {
    mockFetch({ [`GET ${BASE}/invitations`]: () => jsonResponse(200, pageOf([pending])) });
    renderInWorkspace(<InvitationsPage />, { permissions: ['members.read'], roles: [memberRole] });
    expect(await screen.findByText('new@example.test')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Invite member|Resend|Revoke/ })).toBeNull();
  });
});
