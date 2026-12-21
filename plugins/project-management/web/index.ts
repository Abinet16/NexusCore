import { defineWebModule } from '@nexuscore/plugin-sdk/web';

import { MODULE_KEY, PM_PERMISSIONS } from '../shared/constants';
import { ProjectsWidget } from './components/projects-widget';
import { ProjectDetailPage } from './pages/project-detail-page';
import { ProjectsPage } from './pages/projects-page';

export { ProjectDetailPage, ProjectsPage, ProjectsWidget };

/** Web part of Project Management: routes below `/o/[orgSlug]/m/project-management`, nav and the overview widget. */
export default defineWebModule({
  key: MODULE_KEY,
  routes: [
    { path: '/', component: ProjectsPage, requiredPermissions: [PM_PERMISSIONS.PROJECTS_READ] },
    { path: '/projects', component: ProjectsPage, requiredPermissions: [PM_PERMISSIONS.PROJECTS_READ] },
    { path: '/projects/:projectId', component: ProjectDetailPage, requiredPermissions: [PM_PERMISSIONS.PROJECTS_READ] },
  ],
  widgets: [{ key: 'overview', component: ProjectsWidget, requiredPermissions: [PM_PERMISSIONS.PROJECTS_READ] }],
  nav: [{ key: 'projects', label: 'Projects', path: '/projects', requiredPermissions: [PM_PERMISSIONS.PROJECTS_READ] }],
});
