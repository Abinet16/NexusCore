/** @jest-environment jsdom */
import type { PermissionDefinition } from '@nexuscore/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { groupPermissions, PermissionMatrix } from '../permission-matrix';

const catalog: PermissionDefinition[] = [
  { key: 'members.update', description: 'Suspend', group: 'Members', moduleKey: null, scopableResourceTypes: [] },
  { key: 'members.read', description: 'List', group: 'Members', moduleKey: null, scopableResourceTypes: [] },
  { key: 'roles.read', description: 'View roles', group: 'Access', moduleKey: null, scopableResourceTypes: [] },
  {
    key: 'billing.manage',
    description: 'Manage billing',
    group: 'Billing',
    moduleKey: null,
    scopableResourceTypes: [],
  },
  {
    key: 'crm.deal.read',
    description: 'Read deals',
    group: 'Deals',
    moduleKey: 'crm',
    scopableResourceTypes: ['crm.pipeline'],
  },
];

describe('groupPermissions', () => {
  it('groups by catalog group (modules suffixed with their key), sorted by key', () => {
    const groups = groupPermissions(catalog);
    expect(groups.map((g) => g.name)).toEqual(['Members', 'Access', 'Billing', 'Deals (crm)']);
    expect(groups[0]!.permissions.map((p) => p.key)).toEqual(['members.read', 'members.update']);
    expect(groups[0]!.namespaces).toEqual(['members']);
  });
});

describe('PermissionMatrix', () => {
  it('toggles single permissions and whole groups', async () => {
    const onChange = jest.fn();
    const user = userEvent.setup({ delay: null });
    const { rerender } = render(<PermissionMatrix catalog={catalog} value={['members.read']} onChange={onChange} />);
    await user.click(screen.getByRole('checkbox', { name: 'roles.read' }));
    expect(onChange).toHaveBeenLastCalledWith(['members.read', 'roles.read']);
    await user.click(screen.getByRole('checkbox', { name: 'Select all Members permissions' }));
    expect(onChange).toHaveBeenLastCalledWith(['members.read', 'members.update']);
    rerender(<PermissionMatrix catalog={catalog} value={['members.read', 'members.update']} onChange={onChange} />);
    await user.click(screen.getByRole('checkbox', { name: 'Select all Members permissions' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('blocks adding permissions the editor does not hold, but allows removing them', async () => {
    const onChange = jest.fn();
    const user = userEvent.setup({ delay: null });
    render(
      <PermissionMatrix
        catalog={catalog}
        value={['members.update']}
        onChange={onChange}
        grantable={['members.read', 'roles.read']}
      />,
    );
    expect(screen.getByRole('checkbox', { name: 'billing.manage' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'members.update' })).toBeEnabled();
    await user.click(screen.getByRole('checkbox', { name: 'members.update' }));
    expect(onChange).toHaveBeenLastCalledWith([]);
  });

  it('is read-only for system roles', () => {
    render(<PermissionMatrix catalog={catalog} value={['members.read']} readOnly />);
    for (const box of screen.getAllByRole('checkbox')) expect(box).toBeDisabled();
    expect(screen.queryByRole('checkbox', { name: /Select all/ })).toBeNull();
  });
});
