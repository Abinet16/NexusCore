/** @jest-environment jsdom */
import { screen } from '@testing-library/react';
import type { OrganizationContext } from '@nexuscore/contracts';

import { MODULE_WIDGETS } from '../../modules/widget-registry';
import { DashboardWidgets } from '../dashboard-widgets';
import { WorkspaceContext } from '../workspace-context';
import { myOrganization, organizationContext } from '@/test/workspace';
import { renderWithProviders } from '@/test/render';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

function renderWidgets(modules: OrganizationContext['modules'], permissions: string[] = []) {
  const context = { ...organizationContext(permissions), modules };
  return renderWithProviders(
    <WorkspaceContext.Provider value={{ organization: myOrganization(), context }}>
      <DashboardWidgets />
    </WorkspaceContext.Provider>,
  );
}

const mod = (key: string, status: OrganizationContext['modules'][number]['status']) => ({
  key,
  name: key.toUpperCase(),
  version: '1.0.0',
  status,
});

afterEach(() => {
  for (const k of Object.keys(MODULE_WIDGETS)) delete MODULE_WIDGETS[k];
  jest.restoreAllMocks();
});

describe('DashboardWidgets', () => {
  it('renders nothing when no widgets are registered', () => {
    renderWidgets([mod('crm', 'active')]);
    expect(screen.queryByTestId('dashboard-widgets')).toBeNull();
  });

  it('renders widgets only for active modules, with props', () => {
    MODULE_WIDGETS.crm = [
      {
        key: 'deals',
        component: ({ moduleKey, orgSlug }) => (
          <p>
            deals {moduleKey} {orgSlug}
          </p>
        ),
      },
    ];
    MODULE_WIDGETS.pm = [{ key: 'tasks', component: () => <p>tasks widget</p> }];
    renderWidgets([mod('crm', 'active'), mod('pm', 'inactive')]);
    expect(screen.getByText('deals crm acme')).toBeInTheDocument();
    expect(screen.queryByText('tasks widget')).toBeNull();
  });

  it('ignores registered widgets of modules not installed in the organization', () => {
    MODULE_WIDGETS.ghost = [{ key: 'x', component: () => <p>ghost widget</p> }];
    renderWidgets([]);
    expect(screen.queryByText('ghost widget')).toBeNull();
  });

  it('honours requiredPermissions', () => {
    MODULE_WIDGETS.crm = [{ key: 'deals', component: () => <p>secret deals</p>, requiredPermissions: ['audit.read'] }];
    const { unmount } = renderWidgets([mod('crm', 'active')], []);
    expect(screen.queryByText('secret deals')).toBeNull();
    unmount();
    renderWidgets([mod('crm', 'active')], ['audit.read']);
    expect(screen.getByText('secret deals')).toBeInTheDocument();
  });

  it('isolates a throwing widget from its siblings', () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    MODULE_WIDGETS.crm = [
      {
        key: 'bad',
        component: () => {
          throw new Error('boom');
        },
      },
      { key: 'good', component: () => <p>still here</p> },
    ];
    renderWidgets([mod('crm', 'active')]);
    expect(screen.getByRole('alert')).toHaveTextContent('could not be displayed');
    expect(screen.getByText('still here')).toBeInTheDocument();
  });
});
