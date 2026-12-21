/** @jest-environment jsdom */
import type { NavigationItem } from '@nexuscore/contracts';
import { screen, within } from '@testing-library/react';

import { navigation } from '@/test/next-navigation';
import { renderWithProviders } from '@/test/render';
import { myOrganization, organizationContext } from '@/test/workspace';

import { WorkspaceContext } from '../workspace-context';
import { WorkspaceNav } from '../workspace-nav';

jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const moduleNav: NavigationItem[] = [
  { key: 'crm:deals', label: 'Deals', path: '/m/crm/deals', order: 1 },
  {
    key: 'crm:reports',
    label: 'Reports',
    path: '/m/crm/reports',
    children: [{ key: 'crm:reports-sales', label: 'Sales report', path: '/m/crm/reports/sales' }],
  },
];

function renderNav(permissions: string[], navigationItems: NavigationItem[]) {
  const context = { ...organizationContext(permissions), navigation: navigationItems };
  return renderWithProviders(
    <WorkspaceContext.Provider value={{ organization: myOrganization(), context }}>
      <WorkspaceNav />
    </WorkspaceContext.Provider>,
  );
}

describe('WorkspaceNav', () => {
  beforeEach(() => {
    navigation.pathname = '/o/acme';
  });

  it('shows module entries from /context after the core entries', () => {
    renderNav(['modules.read'], moduleNav);
    const links = screen.getAllByRole('link').map((a) => a.textContent);
    expect(links.indexOf('Installed modules')).toBeGreaterThan(-1);
    expect(links.indexOf('Deals')).toBeGreaterThan(links.indexOf('Installed modules'));
    expect(screen.getByRole('link', { name: 'Deals' })).toHaveAttribute('href', '/o/acme/m/crm/deals');
    expect(screen.getByRole('link', { name: 'Marketplace' })).toHaveAttribute('href', '/o/acme/modules');
  });

  it('renders nested module items', () => {
    navigation.pathname = '/o/acme/m/crm/reports/sales';
    renderNav([], moduleNav);
    expect(screen.getByRole('link', { name: 'Sales report' })).toHaveAttribute('aria-current', 'page');
  });

  it('marks the current module page', () => {
    navigation.pathname = '/o/acme/m/crm/deals/42';
    renderNav([], moduleNav);
    expect(screen.getByRole('link', { name: 'Deals' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: 'Overview' })).not.toHaveAttribute('aria-current');
  });

  it('hides marketplace entries without modules.read and renders no module section when empty', () => {
    const { container } = renderNav([], []);
    expect(screen.queryByRole('link', { name: 'Marketplace' })).toBeNull();
    expect(within(container).queryByRole('separator')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Deals' })).toBeNull();
  });
});
