/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';

import { renderInWorkspace } from '@/test/workspace';

import { PermissionGate } from '../permission-gate';
import { RequirePermission } from '../require-permission';

describe('PermissionGate / RequirePermission', () => {
  it('shows children only with the permission (fallback otherwise)', () => {
    renderInWorkspace(
      <>
        <PermissionGate permission="members.read">
          <span>can read</span>
        </PermissionGate>
        <PermissionGate permission="members.delete" fallback={<span>no delete</span>}>
          <span>can delete</span>
        </PermissionGate>
        <PermissionGate permission={['members.delete', 'members.read']} mode="any">
          <span>any of them</span>
        </PermissionGate>
      </>,
      { permissions: ['members.read'] },
    );
    expect(screen.getByText('can read')).toBeInTheDocument();
    expect(screen.queryByText('can delete')).toBeNull();
    expect(screen.getByText('no delete')).toBeInTheDocument();
    expect(screen.getByText('any of them')).toBeInTheDocument();
  });

  it('passes the decision to a render function (disable instead of hide)', () => {
    renderInWorkspace(
      <PermissionGate permission="roles.manage">
        {(allowed) => <button disabled={!allowed}>Create role</button>}
      </PermissionGate>,
      { permissions: ['roles.read'] },
    );
    expect(screen.getByRole('button', { name: 'Create role' })).toBeDisabled();
  });

  it('denies everything outside a workspace', () => {
    render(
      <PermissionGate permission="members.read" fallback={<span>outside</span>}>
        <span>inside</span>
      </PermissionGate>,
    );
    expect(screen.getByText('outside')).toBeInTheDocument();
  });

  it('renders a 403 result instead of a page the caller may not see', () => {
    renderInWorkspace(
      <RequirePermission permission="roles.read">
        <span>roles page</span>
      </RequirePermission>,
      { permissions: ['members.read'] },
    );
    expect(screen.queryByText('roles page')).toBeNull();
    expect(screen.getByText('No access')).toBeInTheDocument();
  });
});
