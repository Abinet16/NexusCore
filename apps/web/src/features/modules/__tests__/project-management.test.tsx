/** @jest-environment jsdom */
import { ProjectDetailPage, ProjectsPage, ProjectsWidget } from '@nexuscore/module-project-management/web';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { jsonResponse, mockFetch, renderWithProviders } from '@/test/render';
import { apiError, myOrganization, ORG_ID, organizationContext, pageOf, renderInWorkspace } from '@/test/workspace';

import { DashboardWidgets } from '../../workspace/dashboard-widgets';
import { WorkspaceContext } from '../../workspace/workspace-context';
import { MODULE_VIEWS } from '../module-registry';
import { MODULE_WIDGETS } from '../widget-registry';
import { matchRoute } from '../web-module-adapter';

jest.mock('@/lib/auth-client', () => jest.requireActual('@/test/auth-client-mock').authClientModule);
jest.mock('next/navigation', () => jest.requireActual('@/test/next-navigation').navigationModule);

const M = `/api/v1/orgs/${ORG_ID}/m/project-management`;
const PM = {
  read: ['project-management.projects.read', 'project-management.tasks.read'],
  all: [
    'project-management.projects.read',
    'project-management.projects.create',
    'project-management.projects.update',
    'project-management.projects.delete',
    'project-management.tasks.read',
    'project-management.tasks.manage',
    'members.read',
  ],
};
const project = (over = {}) => ({
  id: 'p1',
  name: 'Apollo',
  description: 'Moon',
  status: 'ACTIVE',
  taskCount: 2,
  createdById: 'u1',
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const task = (over = {}) => ({
  id: 't1',
  projectId: 'p1',
  title: 'Design',
  description: null,
  status: 'todo',
  assigneeUserId: null,
  assignee: null,
  dueAt: null,
  completedAt: null,
  createdById: 'u1',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const pageProps = (permissions: string[], params: Record<string, string> = {}): Parameters<typeof ProjectsPage>[0] => ({
  organizationId: ORG_ID,
  orgSlug: 'acme',
  moduleKey: 'project-management',
  path: [],
  params,
  permissions,
});

const Projects = ProjectsPage;
const Detail = ProjectDetailPage;
const Widget = ProjectsWidget;

describe('matchRoute', () => {
  it('matches static and :param segments', () => {
    expect(matchRoute('/projects', ['projects'])).toEqual({});
    expect(matchRoute('/', [])).toEqual({});
    expect(matchRoute('/projects/:projectId', ['projects', 'a%20b'])).toEqual({ projectId: 'a b' });
    expect(matchRoute('/projects/:projectId', ['projects'])).toBeNull();
    expect(matchRoute('/projects', ['tasks'])).toBeNull();
  });
});

describe('web registration', () => {
  it('the module registers its view and widget in the P8-5 / P9-1 registries', () => {
    expect(MODULE_VIEWS['project-management']).toBeDefined();
    expect(MODULE_WIDGETS['project-management']).toEqual([
      expect.objectContaining({ key: 'overview', requiredPermissions: ['project-management.projects.read'] }),
    ]);
  });

  it('the host view routes /projects and /projects/:id, 404s unknown paths and 403s without permission', async () => {
    const View = MODULE_VIEWS['project-management']!;
    mockFetch({ [`GET ${M}/projects`]: () => jsonResponse(200, pageOf([project()])) });
    const ok = renderInWorkspace(
      <View orgId={ORG_ID} orgSlug="acme" moduleKey="project-management" path={['projects']} />,
      { permissions: PM.read },
    );
    expect(await screen.findByRole('link', { name: 'Apollo' })).toHaveAttribute(
      'href',
      '/o/acme/m/project-management/projects/p1',
    );
    ok.unmount();

    renderInWorkspace(<View orgId={ORG_ID} orgSlug="acme" moduleKey="project-management" path={['nope']} />, {
      permissions: PM.read,
    });
    expect(screen.getByText('Page not found')).toBeInTheDocument();
  });

  it('403 view without projects.read', () => {
    const View = MODULE_VIEWS['project-management']!;
    renderInWorkspace(<View orgId={ORG_ID} orgSlug="acme" moduleKey="project-management" path={['projects']} />, {
      permissions: [],
    });
    expect(screen.getByText('Not allowed')).toBeInTheDocument();
  });
});

describe('ProjectsPage', () => {
  it('lists projects with task counts; a plain reader sees no create/edit/delete actions', async () => {
    mockFetch({
      [`GET ${M}/projects`]: () =>
        jsonResponse(200, pageOf([project(), project({ id: 'p2', name: 'Gemini', description: null, taskCount: 0 })])),
    });
    renderInWorkspace(<Projects {...pageProps(PM.read)} />, { permissions: PM.read });
    expect(await screen.findByRole('link', { name: 'Apollo' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Gemini' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New project' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  it('shows the empty state and an error with retry', async () => {
    const { fn } = mockFetch({ [`GET ${M}/projects`]: () => jsonResponse(200, pageOf([])) });
    const { unmount } = renderInWorkspace(<Projects {...pageProps(PM.read)} />, { permissions: PM.read });
    expect(await screen.findByText('No projects yet')).toBeInTheDocument();
    unmount();
    fn.mockImplementation(async () => jsonResponse(500, apiError('INTERNAL_ERROR')));
    renderInWorkspace(<Projects {...pageProps(PM.read)} />, { permissions: PM.read });
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('creates a project (POST) and reloads the list', async () => {
    let items = [project()];
    const { calls } = mockFetch({
      [`GET ${M}/projects`]: () => jsonResponse(200, pageOf(items)),
      [`POST ${M}/projects`]: () => {
        items = [...items, project({ id: 'p3', name: 'Skylab' })];
        return jsonResponse(201, { data: project({ id: 'p3', name: 'Skylab' }) });
      },
    });
    const user = userEvent.setup();
    renderInWorkspace(<Projects {...pageProps(PM.all)} />, { permissions: PM.all });
    await screen.findByRole('link', { name: 'Apollo' });
    await user.click(screen.getByRole('button', { name: 'New project' }));
    await user.type(await screen.findByLabelText('Name'), 'Skylab');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByRole('link', { name: 'Skylab' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ name: 'Skylab' });
  });

  it('shows the plan-limit message when the API answers LIMIT_EXCEEDED', async () => {
    mockFetch({
      [`GET ${M}/projects`]: () => jsonResponse(200, pageOf([])),
      [`POST ${M}/projects`]: () =>
        jsonResponse(403, apiError('LIMIT_EXCEEDED', { feature: 'limit.projects', limit: 2, current: 2 })),
    });
    const user = userEvent.setup();
    renderInWorkspace(<Projects {...pageProps(PM.all)} />, { permissions: PM.all });
    await user.click(await screen.findByRole('button', { name: 'New project' }));
    await user.type(await screen.findByLabelText('Name'), 'Third');
    await user.click(screen.getByRole('button', { name: 'Create project' }));
    expect(await screen.findByText(/project limit has been reached/)).toBeInTheDocument();
  });

  it('archives a project', async () => {
    const { calls } = mockFetch({
      [`GET ${M}/projects`]: () => jsonResponse(200, pageOf([project()])),
      [`POST ${M}/projects/p1/archive`]: () => jsonResponse(200, { data: project({ status: 'ARCHIVED' }) }),
    });
    const user = userEvent.setup();
    renderInWorkspace(<Projects {...pageProps(PM.all)} />, { permissions: PM.all });
    await user.click(await screen.findByRole('button', { name: 'Archive' }));
    await waitFor(() =>
      expect(calls.some((c) => c.method === 'POST' && c.url.endsWith('/projects/p1/archive'))).toBe(true),
    );
  });
});

describe('ProjectDetailPage', () => {
  const routes = (tasks = [task()], status = 'ACTIVE') => ({
    [`GET ${M}/projects/p1`]: () => jsonResponse(200, { data: project({ status }) }),
    [`GET ${M}/projects/p1/tasks`]: () => jsonResponse(200, pageOf(tasks)),
    [`GET ${M}/statuses`]: () =>
      jsonResponse(200, { data: { statuses: ['todo', 'in_progress', 'done'], completionStatus: 'done' } }),
    [`GET /api/v1/orgs/${ORG_ID}/members`]: () =>
      jsonResponse(
        200,
        pageOf([{ id: 'm1', status: 'active', user: { id: 'u-ann', name: 'Ann', email: 'a@x.io', image: null } }]),
      ),
  });

  it('lists tasks and changes a task status', async () => {
    const { calls } = mockFetch({
      ...routes(),
      [`PATCH ${M}/projects/p1/tasks/t1`]: () => jsonResponse(200, { data: task({ status: 'in_progress' }) }),
    });
    const user = userEvent.setup();
    renderInWorkspace(<Detail {...pageProps(PM.all, { projectId: 'p1' })} />, { permissions: PM.all });
    expect(await screen.findByRole('heading', { name: 'Apollo' })).toBeInTheDocument();
    expect(await screen.findByText('Design')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Status of Design' }));
    await user.click(await screen.findByText('In progress'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ status: 'in_progress' }));
  });

  it('assigns a task to a member', async () => {
    const { calls } = mockFetch({
      ...routes(),
      [`PATCH ${M}/projects/p1/tasks/t1`]: () => jsonResponse(200, { data: task({ assigneeUserId: 'u-ann' }) }),
    });
    const user = userEvent.setup();
    renderInWorkspace(<Detail {...pageProps(PM.all, { projectId: 'p1' })} />, { permissions: PM.all });
    await user.click(await screen.findByRole('combobox', { name: 'Assignee of Design' }));
    await user.click(await screen.findByText('Ann'));
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ assigneeUserId: 'u-ann' }));
  });

  it('adds a task', async () => {
    const { calls } = mockFetch({
      ...routes(),
      [`POST ${M}/projects/p1/tasks`]: () => jsonResponse(201, { data: task({ id: 't2', title: 'Build' }) }),
    });
    const user = userEvent.setup();
    renderInWorkspace(<Detail {...pageProps(PM.all, { projectId: 'p1' })} />, { permissions: PM.all });
    await user.click(await screen.findByRole('button', { name: 'Add task' }));
    await user.type(await screen.findByLabelText('Title'), 'Build');
    await user.click(screen.getByRole('button', { name: 'Create task' }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')?.body).toMatchObject({ title: 'Build', status: 'todo' }),
    );
  });

  it('is read-only for an archived project and for readers without tasks.manage', async () => {
    mockFetch(
      routes([task({ assignee: { id: 'u-ann', name: 'Ann', avatarUrl: null }, assigneeUserId: 'u-ann' })], 'ARCHIVED'),
    );
    const { unmount } = renderInWorkspace(<Detail {...pageProps(PM.all, { projectId: 'p1' })} />, {
      permissions: PM.all,
    });
    expect(await screen.findByText(/This project is archived/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Status of Design' })).not.toBeInTheDocument();
    unmount();

    mockFetch(routes());
    renderInWorkspace(<Detail {...pageProps(PM.read, { projectId: 'p1' })} />, { permissions: PM.read });
    expect(await screen.findByText('Design')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add task' })).not.toBeInTheDocument();
  });

  it('shows an error when the project is not found (other tenant / deleted)', async () => {
    mockFetch({
      [`GET ${M}/projects/p1`]: () => jsonResponse(404, apiError('NOT_FOUND')),
      [`GET ${M}/projects/p1/tasks`]: () => jsonResponse(404, apiError('NOT_FOUND')),
      [`GET ${M}/statuses`]: () => jsonResponse(200, { data: { statuses: ['todo'], completionStatus: 'todo' } }),
    });
    renderInWorkspace(<Detail {...pageProps(PM.read, { projectId: 'p1' })} />, { permissions: PM.read });
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer exists');
  });
});

describe('dashboard widget', () => {
  it('renders the summary figures', async () => {
    mockFetch({
      [`GET ${M}/summary`]: () =>
        jsonResponse(200, {
          data: { activeProjects: 2, archivedProjects: 1, openTasks: 5, completedTasks: 3, limit: 10 },
        }),
    });
    renderInWorkspace(<Widget orgId={ORG_ID} orgSlug="acme" moduleKey="project-management" />, {
      permissions: PM.read,
    });
    const card = await screen.findByText('Active projects');
    expect(card.closest('.ant-statistic')).toHaveTextContent('2/ 10');
    expect(screen.getByText('Open tasks').closest('.ant-statistic')).toHaveTextContent('5');
    expect(screen.getByRole('link', { name: 'View projects' })).toHaveAttribute(
      'href',
      '/o/acme/m/project-management/projects',
    );
  });

  it('is isolated: an unavailable API gives a notice, not a crash', async () => {
    mockFetch({ [`GET ${M}/summary`]: () => jsonResponse(500, apiError('INTERNAL_ERROR')) });
    renderInWorkspace(<Widget orgId={ORG_ID} orgSlug="acme" moduleKey="project-management" />, {
      permissions: PM.read,
    });
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
  });

  it('shows on the organization dashboard only for an active module and with the permission', async () => {
    mockFetch({
      [`GET ${M}/summary`]: () =>
        jsonResponse(200, {
          data: { activeProjects: 1, archivedProjects: 0, openTasks: 0, completedTasks: 0, limit: null },
        }),
    });
    const withModule = (status: 'active' | 'inactive', permissions: readonly string[]) =>
      renderWithProviders(
        <WorkspaceContext.Provider
          value={{
            organization: myOrganization(),
            context: {
              ...organizationContext(permissions),
              modules: [{ key: 'project-management', name: 'Project Management', version: '1.0.0', status }],
            },
          }}
        >
          <DashboardWidgets />
        </WorkspaceContext.Provider>,
      );

    const inactive = withModule('inactive', PM.read);
    expect(screen.queryByTestId('dashboard-widgets')).not.toBeInTheDocument();
    inactive.unmount();
    const denied = withModule('active', []);
    expect(screen.queryByTestId('dashboard-widgets')).not.toBeInTheDocument();
    denied.unmount();
    withModule('active', PM.read);
    expect(await screen.findByText('Active projects')).toBeInTheDocument();
    expect(screen.getByTestId('widget-project-management-overview')).toBeInTheDocument();
  });
});
