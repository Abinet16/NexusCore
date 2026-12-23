/** @jest-environment jsdom */
import { screen } from '@testing-library/react';

import type { OrganizationContext } from '@nexuscore/contracts';

import { renderWithProviders } from '@/test/render';
import { myOrganization, organizationContext } from '@/test/workspace';

import { WorkspaceContext } from '../../workspace/workspace-context';
import { ModuleHost } from '../module-host';
import { MODULE_VIEWS } from '../module-registry';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

type Status = 'active' | 'inactive' | 'installing' | 'failed' | 'uninstalling' | 'uninstalled';

function renderHost(
  status: Status | null,
  opts: { path?: string[]; entitlement?: boolean; permissions?: string[] } = {},
) {
  const context: OrganizationContext = {
    ...organizationContext(opts.permissions ?? ['modules.read', 'modules.manage']),
    modules: status ? [{ key: 'crm', name: 'CRM', version: '1.0.0', status }] : [],
    entitlements:
      opts.entitlement === undefined
        ? null
        : ({
            organizationId: 'o',
            planKey: 'free',
            version: 1,
            features: { 'module.crm': { enabled: opts.entitlement } },
          } as unknown as OrganizationContext['entitlements']),
  };
  return renderWithProviders(
    <WorkspaceContext.Provider value={{ organization: myOrganization(), context }}>
      <ModuleHost moduleKey="crm" path={opts.path ?? []} />
    </WorkspaceContext.Provider>,
  );
}

afterEach(() => {
  for (const k of Object.keys(MODULE_VIEWS)) delete MODULE_VIEWS[k];
});

describe('ModuleHost', () => {
  it('renders the placeholder shell for an active module', () => {
    renderHost('active', { path: ['deals', '42'] });
    expect(screen.getByTestId('module-host')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'CRM' })).toBeInTheDocument();
    expect(screen.getByText('This module has no web interface yet')).toBeInTheDocument();
    expect(screen.getByText(/requested: \/deals\/42/)).toBeInTheDocument();
  });

  it('renders a registered module view (extension point)', () => {
    MODULE_VIEWS.crm = ({ path, moduleKey }) => (
      <div>
        view {moduleKey} {path.join('/')}
      </div>
    );
    renderHost('active', { path: ['deals'] });
    expect(screen.getByText('view crm deals')).toBeInTheDocument();
  });

  it('shows 404 when the module is not installed or uninstalled', () => {
    const { unmount } = renderHost(null);
    expect(screen.getByText('Module not found')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Browse the marketplace' })).toHaveAttribute('href', '/o/acme/modules');
    unmount();
    renderHost('uninstalled');
    expect(screen.getByText('Module not found')).toBeInTheDocument();
  });

  it('shows 403 for a disabled module with a manage link', () => {
    renderHost('inactive');
    expect(screen.getByText('CRM is disabled')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage installed modules' })).toHaveAttribute(
      'href',
      '/o/acme/modules/installed',
    );
    expect(screen.queryByTestId('module-host')).toBeNull();
  });

  it('does not offer the manage link without modules.manage', () => {
    renderHost('inactive', { permissions: ['modules.read'] });
    expect(screen.queryByRole('link', { name: 'Manage installed modules' })).toBeNull();
  });

  it('shows 403 for a module that is still installing', () => {
    renderHost('installing');
    expect(screen.getByText('CRM is not available')).toBeInTheDocument();
  });

  it('shows 403 when the plan no longer includes the module', () => {
    renderHost('active', { entitlement: false });
    expect(screen.getByText('Not included in your plan')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View plans' })).toHaveAttribute('href', '/o/acme/billing');
  });
});
