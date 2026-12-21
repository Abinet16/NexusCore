import { defineWebModule } from '@nexuscore/plugin-sdk/web';

import { MODULE_KEY, RA_PERMISSIONS } from '../shared/constants';
import { ReportingWidget } from './components/overview-widget';
import { DashboardsPage } from './pages/dashboards-page';

export { DashboardsPage, ReportingWidget };

/** Web part of Reporting & Analytics: routes below `/o/[orgSlug]/m/reporting-analytics`, nav and the overview widget. */
export default defineWebModule({
  key: MODULE_KEY,
  routes: [
    { path: '/', component: DashboardsPage, requiredPermissions: [RA_PERMISSIONS.DASHBOARDS_READ] },
    { path: '/dashboards', component: DashboardsPage, requiredPermissions: [RA_PERMISSIONS.DASHBOARDS_READ] },
  ],
  widgets: [{ key: 'overview', component: ReportingWidget, requiredPermissions: [RA_PERMISSIONS.DASHBOARDS_READ] }],
  nav: [
    { key: 'dashboards', label: 'Reports', path: '/dashboards', requiredPermissions: [RA_PERMISSIONS.DASHBOARDS_READ] },
  ],
});
