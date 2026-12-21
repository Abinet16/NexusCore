/** P10-1 — Project Management module end to end: install, CRUD, permissions, tenant isolation, limits, lifecycle, audit, events. */
import { randomUUID } from 'node:crypto';

import { REDIS_KEYS } from '@nexuscore/contracts';
import projectManagement from '@nexuscore/module-project-management/server';
import { type ModuleContext, PLUGIN_DB, type PluginDb } from '@nexuscore/plugin-sdk/server';

import { ModuleLifecycleRunner } from '../modules/module-installations/application/module-lifecycle.runner.js';
import { unlimitedSnapshot } from './support/billing-stub.js';
import { addMember, cleanupOrgs, createOrg, systemRoleId, type TestOrg } from './support/rbac.js';
import { startCoreApi, type TestCoreApi } from './support/test-app.js';

type Err = { error: { code: string; meta?: Record<string, unknown> } };
type Project = { id: string; name: string; description: string | null; status: string; taskCount: number };
type Task = {
  id: string;
  projectId: string;
  title: string;
  status: string;
  assigneeUserId: string | null;
  assignee: { id: string; name: string } | null;
  completedAt: string | null;
};
type One<T> = { data: T };
type Many<T> = { data: T[]; meta: { pagination: { totalItems: number } } };

const KEY = 'project-management';
const PERM = (p: string) => `project-management.${p}`;

describe('project-management module (P10-1)', () => {
  let api: TestCoreApi;
  let runner: ModuleLifecycleRunner;
  const orgIds: string[] = [];
  let ver = 9000;

  const entitle = async (orgId: string, opts: { module?: boolean; projectLimit?: number | null } = {}) => {
    const v = ++ver;
    const snap = unlimitedSnapshot(orgId, v);
    snap.features[`module.${KEY}`] = { type: 'boolean', enabled: opts.module ?? true, limit: null };
    snap.features['limit.projects'] = { type: 'limit', enabled: true, limit: opts.projectLimit ?? null };
    api.billing.set(snap);
    await api.redis.set(REDIS_KEYS.entitlementsVersion(orgId), String(v));
  };
  const newOrg = async (
    label: string,
    opts: { projectLimit?: number | null; install?: boolean } = {},
  ): Promise<TestOrg> => {
    const org = await createOrg(api, label);
    orgIds.push(org.orgId);
    await entitle(org.orgId, opts.projectLimit !== undefined ? { projectLimit: opts.projectLimit } : {});
    if (opts.install !== false) {
      expect((await org.owner.client.post(`${org.base}/modules/${KEY}/install`, {})).status).toBe(201);
      await runner.idle();
    }
    return org;
  };
  const m = (org: TestOrg, path = '') => `${org.base}/m/${KEY}${path}`;
  const createProject = async (org: TestOrg, name = 'Apollo', who = org.owner) => {
    const res = await who.client.post<One<Project>>(m(org, '/projects'), { name });
    expect(res.status).toBe(201);
    return res.body.data;
  };

  beforeAll(async () => {
    api = await startCoreApi({}, { manifests: [projectManagement.manifest], serverModules: [projectManagement] });
    runner = api.app.get(ModuleLifecycleRunner);
    // PM is a real module of the shared test database: other suites boot without it in their manifest list, and the
    // registry sync then marks it platform-DISABLED (a removed module is never re-enabled automatically).
    await api.prisma.module.updateMany({ where: { key: KEY }, data: { status: 'ACTIVE' } });
  });
  afterAll(async () => {
    await api.prisma.pmTask.deleteMany({ where: { organizationId: { in: orgIds } } });
    await api.prisma.pmProject.deleteMany({ where: { organizationId: { in: orgIds } } });
    await cleanupOrgs(api, orgIds);
    await api.close();
  });

  it('registry: manifest registered with its permissions and role grants; installs and shows navigation', async () => {
    const org = await newOrg('nav');
    const ctx = await org.owner.client.get<{
      data: { navigation: { key: string; path: string }[]; modules: { key: string; status: string }[] };
    }>(`${org.base}/context`);
    expect(ctx.body.data.modules).toEqual([expect.objectContaining({ key: KEY, status: 'active' })]);
    expect(ctx.body.data.navigation).toEqual([
      expect.objectContaining({ key: `${KEY}:projects`, path: `/m/${KEY}/projects` }),
    ]);
    const perms = await api.prisma.permission.findMany({
      where: { key: { startsWith: `${KEY}.` } },
      select: { key: true },
    });
    expect(perms.map((p) => p.key).sort()).toEqual(
      ['projects.create', 'projects.delete', 'projects.read', 'projects.update', 'tasks.manage', 'tasks.read']
        .map(PERM)
        .sort(),
    );
    const member = await addMember(api, org, 'pm-nav-member');
    const memberCtx = await member.client.get<{ data: { navigation: { key: string }[] } }>(`${org.base}/context`);
    expect(memberCtx.body.data.navigation).toEqual([expect.objectContaining({ key: `${KEY}:projects` })]);
  });

  it('projects: create / list / get / update / archive / restore / delete with audit rows', async () => {
    const org = await newOrg('crud');
    const created = await createProject(org, '  My   Project ');
    expect(created).toMatchObject({ name: 'My Project', status: 'ACTIVE', taskCount: 0 });

    const list = await org.owner.client.get<Many<Project>>(m(org, '/projects'));
    expect(list.status).toBe(200);
    expect(list.body.data.map((p) => p.id)).toEqual([created.id]);
    expect(list.body.meta.pagination.totalItems).toBe(1);
    expect((await org.owner.client.get<Many<Project>>(m(org, '/projects?q=zzz'))).body.data).toEqual([]);

    const upd = await org.owner.client.patch<One<Project>>(m(org, `/projects/${created.id}`), {
      description: 'Moon landing',
    });
    expect(upd.body.data).toMatchObject({ name: 'My Project', description: 'Moon landing' });
    expect((await org.owner.client.patch(m(org, `/projects/${created.id}`), {})).status).toBe(400);
    expect((await org.owner.client.patch(m(org, `/projects/${created.id}`), { status: 'ARCHIVED' })).status).toBe(400); // strict DTO

    const arch = await org.owner.client.post<One<Project>>(m(org, `/projects/${created.id}/archive`));
    expect(arch.body.data.status).toBe('ARCHIVED');
    expect((await org.owner.client.get<Many<Project>>(m(org, '/projects?status=ACTIVE'))).body.data).toEqual([]);
    const rest = await org.owner.client.post<One<Project>>(m(org, `/projects/${created.id}/restore`));
    expect(rest.body.data.status).toBe('ACTIVE');

    expect((await org.owner.client.delete(m(org, `/projects/${created.id}`))).status).toBe(204);
    expect((await org.owner.client.get<Err>(m(org, `/projects/${created.id}`))).status).toBe(404);
    expect((await org.owner.client.get<Err>(m(org, '/projects/not-a-uuid'))).status).toBe(404);

    const audits = await api.prisma.auditLog.findMany({
      where: { organizationId: org.orgId, action: { startsWith: `module.${KEY}.` } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual(
      ['project_created', 'project_updated', 'project_archived', 'project_restored', 'project_deleted'].map(
        (a) => `module.${KEY}.${a}`,
      ),
    );
    expect(audits[0]).toMatchObject({ actorUserId: org.owner.userId });
  });

  it('tasks: create / list / status / assign (notification) / complete (event) / delete; unknown status and non-member assignee rejected', async () => {
    const org = await newOrg('tasks');
    const member = await addMember(api, org, 'pm-assignee');
    const outsider = await createOrg(api, 'pm-outsider');
    orgIds.push(outsider.orgId);
    const project = await createProject(org);
    const tasks = m(org, `/projects/${project.id}/tasks`);

    expect(
      (await org.owner.client.get<One<{ statuses: string[]; completionStatus: string }>>(m(org, '/statuses'))).body
        .data,
    ).toEqual({
      statuses: ['todo', 'in_progress', 'done'],
      completionStatus: 'done',
    });

    const t = await org.owner.client.post<One<Task>>(tasks, {
      title: 'Design',
      assigneeUserId: member.userId,
      dueAt: '2027-01-01T00:00:00.000Z',
    });
    expect(t.status).toBe(201);
    expect(t.body.data).toMatchObject({
      title: 'Design',
      status: 'todo',
      assigneeUserId: member.userId,
      assignee: { id: member.userId },
      completedAt: null,
    });

    const note = await api.prisma.notification.findFirst({
      where: { organizationId: org.orgId, userId: member.userId, type: 'project-management.task_assigned' },
    });
    expect(note).not.toBeNull();

    const bad = await org.owner.client.post<Err>(tasks, { title: 'X', status: 'nope' });
    expect(bad.status).toBe(400);
    const stranger = await org.owner.client.post<Err>(tasks, { title: 'X', assigneeUserId: outsider.owner.userId });
    expect(stranger.status).toBe(400);

    const prog = await org.owner.client.patch<One<Task>>(`${tasks}/${t.body.data.id}`, { status: 'in_progress' });
    expect(prog.body.data.status).toBe('in_progress');
    const done = await org.owner.client.patch<One<Task>>(`${tasks}/${t.body.data.id}`, { status: 'done' });
    expect(done.body.data.completedAt).not.toBeNull();
    const event = await api.prisma.outboxEvent.findFirst({
      where: { organizationId: org.orgId, type: 'project-management.task_completed' },
    });
    expect(event).not.toBeNull();
    const reopened = await org.owner.client.patch<One<Task>>(`${tasks}/${t.body.data.id}`, {
      status: 'todo',
      assigneeUserId: null,
    });
    expect(reopened.body.data).toMatchObject({ completedAt: null, assigneeUserId: null, assignee: null });

    const list = await org.owner.client.get<Many<Task>>(`${tasks}?status=todo`);
    expect(list.body.data.map((x) => x.id)).toEqual([t.body.data.id]);
    expect((await org.owner.client.get<One<Project>>(m(org, `/projects/${project.id}`))).body.data.taskCount).toBe(1);
    const summary = await org.owner.client.get<
      One<{ activeProjects: number; openTasks: number; completedTasks: number }>
    >(m(org, '/summary'));
    expect(summary.body.data).toMatchObject({ activeProjects: 1, openTasks: 1, completedTasks: 0 });

    // archived project: tasks are read-only
    await org.owner.client.post(m(org, `/projects/${project.id}/archive`));
    expect((await org.owner.client.post<Err>(tasks, { title: 'late' })).body.error.code).toBe(
      'BUSINESS_RULE_VIOLATION',
    );
    await org.owner.client.post(m(org, `/projects/${project.id}/restore`));

    expect((await org.owner.client.delete(`${tasks}/${t.body.data.id}`)).status).toBe(204);
    expect((await org.owner.client.get<Many<Task>>(tasks)).body.data).toEqual([]);
    // deleting the project removes its tasks
    const t2 = await org.owner.client.post<One<Task>>(tasks, { title: 'bye' });
    await org.owner.client.delete(m(org, `/projects/${project.id}`));
    expect(await api.prisma.pmTask.count({ where: { id: t2.body.data.id } })).toBe(0);
  });

  it('permissions: member can read and manage tasks but not create/update/delete projects; custom role scoped to one project', async () => {
    const org = await newOrg('perms');
    const member = await addMember(api, org, 'pm-member');
    const viewer = await createOrgMemberWithoutPm(org);
    const a = await createProject(org, 'A');
    const b = await createProject(org, 'B');

    expect((await member.client.get(m(org, '/projects'))).status).toBe(200);
    expect((await member.client.get(m(org, `/projects/${a.id}`))).status).toBe(200);
    for (const res of [
      await member.client.post<Err>(m(org, '/projects'), { name: 'nope' }),
      await member.client.patch<Err>(m(org, `/projects/${a.id}`), { name: 'nope' }),
      await member.client.post<Err>(m(org, `/projects/${a.id}/archive`)),
      await member.client.delete<Err>(m(org, `/projects/${a.id}`)),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('PERMISSION_DENIED');
    }
    const task = await member.client.post<One<Task>>(m(org, `/projects/${a.id}/tasks`), { title: 'by member' });
    expect(task.status).toBe(201);
    expect(
      (await member.client.patch(m(org, `/projects/${a.id}/tasks/${task.body.data.id}`), { status: 'done' })).status,
    ).toBe(200);

    // a member whose role grants nothing of the module is denied everywhere
    expect((await viewer.client.get<Err>(m(org, '/projects'))).status).toBe(403);
    expect((await viewer.client.get<Err>(m(org, `/projects/${a.id}/tasks`))).status).toBe(403);

    // project lead: custom role with projects.update scoped to project A only
    const role = await org.owner.client.post<One<{ id: string }>>(`${org.base}/roles`, {
      key: 'pm-lead',
      name: 'PM lead',
      permissionKeys: [PERM('projects.update')],
    });
    expect(role.status).toBe(201);
    const assigned = await org.owner.client.post(`${org.base}/members/${member.membershipId}/roles`, {
      roleId: role.body.data.id,
      scope: { type: 'project-management.project', id: a.id },
    });
    expect(assigned.status).toBe(201);
    expect((await member.client.patch(m(org, `/projects/${a.id}`), { name: 'A renamed' })).status).toBe(200);
    expect((await member.client.patch<Err>(m(org, `/projects/${b.id}`), { name: 'B renamed' })).status).toBe(403);
  });

  // a member of the org holding only the `billing_manager` system role: no module permission at all
  async function createOrgMemberWithoutPm(org: TestOrg) {
    const roleId = await systemRoleId(api, 'billing_manager');
    expect(roleId).toBeTruthy();
    return addMember(api, org, 'pm-viewer', ['billing_manager']);
  }

  it('tenant isolation: org B cannot read, change or delete org A projects and tasks (404), lists are disjoint', async () => {
    const orgA = await newOrg('iso-a');
    const orgB = await newOrg('iso-b');
    const a = await createProject(orgA, 'Secret A');
    const task = (await orgA.owner.client.post<One<Task>>(m(orgA, `/projects/${a.id}/tasks`), { title: 'secret task' }))
      .body.data;
    const b = await createProject(orgB, 'B only');

    // A's id through B's own (installed, entitled) module routes
    for (const res of [
      await orgB.owner.client.get<Err>(m(orgB, `/projects/${a.id}`)),
      await orgB.owner.client.patch<Err>(m(orgB, `/projects/${a.id}`), { name: 'hacked' }),
      await orgB.owner.client.post<Err>(m(orgB, `/projects/${a.id}/archive`)),
      await orgB.owner.client.delete<Err>(m(orgB, `/projects/${a.id}`)),
      await orgB.owner.client.get<Err>(m(orgB, `/projects/${a.id}/tasks`)),
      await orgB.owner.client.post<Err>(m(orgB, `/projects/${a.id}/tasks`), { title: 'x' }),
      await orgB.owner.client.patch<Err>(m(orgB, `/projects/${a.id}/tasks/${task.id}`), { status: 'done' }),
      await orgB.owner.client.delete<Err>(m(orgB, `/projects/${a.id}/tasks/${task.id}`)),
      // own project, foreign task id
      await orgB.owner.client.patch<Err>(m(orgB, `/projects/${b.id}/tasks/${task.id}`), { status: 'done' }),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    }
    // A's org id in the URL: B's user is not a member → 403, nothing leaks
    expect((await orgB.owner.client.get(m(orgA, `/projects/${a.id}`))).status).toBe(403);

    expect((await orgB.owner.client.get<Many<Project>>(m(orgB, '/projects'))).body.data.map((p) => p.id)).toEqual([
      b.id,
    ]);
    // untouched
    const row = await api.prisma.pmProject.findUniqueOrThrow({ where: { id: a.id } });
    expect(row).toMatchObject({ name: 'Secret A', status: 'ACTIVE', organizationId: orgA.orgId });
    expect((await api.prisma.pmTask.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('todo');
  });

  it('database: composite FK refuses a task whose project belongs to another organization', async () => {
    const orgA = await newOrg('fk-a');
    const orgB = await newOrg('fk-b');
    const a = await createProject(orgA);
    await expect(
      api.prisma.pmTask.create({
        data: {
          organizationId: orgB.orgId,
          projectId: a.id,
          title: 'x',
          status: 'todo',
          createdById: orgB.owner.userId,
        },
      }),
    ).rejects.toThrow(/foreign key/i);
  });

  it('limit.projects: creating beyond the limit answers 403 LIMIT_EXCEEDED; archived projects do not count; restore re-checks', async () => {
    const org = await newOrg('limit', { projectLimit: 2 });
    const p1 = await createProject(org, 'one');
    await createProject(org, 'two');
    const over = await org.owner.client.post<Err>(m(org, '/projects'), { name: 'three' });
    expect(over.status).toBe(403);
    expect(over.body.error).toMatchObject({
      code: 'LIMIT_EXCEEDED',
      meta: { feature: 'limit.projects', limit: 2, current: 2 },
    });
    expect(await api.prisma.pmProject.count({ where: { organizationId: org.orgId } })).toBe(2);

    await org.owner.client.post(m(org, `/projects/${p1.id}/archive`));
    const three = await createProject(org, 'three');
    const restore = await org.owner.client.post<Err>(m(org, `/projects/${p1.id}/restore`));
    expect(restore.body.error.code).toBe('LIMIT_EXCEEDED');
    await org.owner.client.delete(m(org, `/projects/${three.id}`));
    expect((await org.owner.client.post(m(org, `/projects/${p1.id}/restore`))).status).toBe(200);

    const summary = await org.owner.client.get<One<{ limit: number | null }>>(m(org, '/summary'));
    expect(summary.body.data.limit).toBe(2);

    // concurrent creates never exceed the limit
    const org2 = await newOrg('limit-race', { projectLimit: 1 });
    const results = await Promise.all(
      [1, 2, 3, 4].map((i) => org2.owner.client.post(m(org2, '/projects'), { name: `race ${i}` })),
    );
    expect(results.filter((r) => r.status === 201).length).toBeLessThanOrEqual(1);
    expect(await api.prisma.pmProject.count({ where: { organizationId: org2.orgId } })).toBeLessThanOrEqual(1);
  });

  it('configuration: custom task statuses drive validation and completion', async () => {
    const org = await newOrg('config');
    const cfg = await org.owner.client.put(`${org.base}/modules/${KEY}/configuration`, {
      values: { defaultTaskStatuses: ['open', 'review', 'shipped'] },
    });
    expect(cfg.status).toBeLessThan(300);
    const project = await createProject(org);
    const tasks = m(org, `/projects/${project.id}/tasks`);
    expect((await org.owner.client.post<Err>(tasks, { title: 'a', status: 'todo' })).status).toBe(400);
    const t = await org.owner.client.post<One<Task>>(tasks, { title: 'a' });
    expect(t.body.data.status).toBe('open');
    const done = await org.owner.client.patch<One<Task>>(`${tasks}/${t.body.data.id}`, { status: 'shipped' });
    expect(done.body.data.completedAt).not.toBeNull();
  });

  it('lifecycle: deactivated → 403 MODULE_NOT_ACTIVE, data kept; reactivated → works; not installed → 404; entitlement lost → 403', async () => {
    const org = await newOrg('life');
    const project = await createProject(org);
    expect((await org.owner.client.post(`${org.base}/modules/${KEY}/deactivate`)).status).toBeLessThan(300);
    const denied = await org.owner.client.get<Err>(m(org, '/projects'));
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('MODULE_NOT_ACTIVE');
    expect((await org.owner.client.post<Err>(m(org, '/projects'), { name: 'x' })).body.error.code).toBe(
      'MODULE_NOT_ACTIVE',
    );
    expect((await org.owner.client.post(`${org.base}/modules/${KEY}/activate`)).status).toBeLessThan(300);
    expect((await org.owner.client.get<One<Project>>(m(org, `/projects/${project.id}`))).body.data.id).toBe(project.id);

    const none = await newOrg('life-none', { install: false });
    expect((await none.owner.client.get<Err>(m(none, '/projects'))).status).toBe(404);

    await entitle(org.orgId, { module: false });
    const lost = await org.owner.client.get<Err>(m(org, '/projects'));
    expect(lost.body.error.code).toBe('ENTITLEMENT_REQUIRED');
  });

  it('PLUGIN_DB: exactly the pm_ models are reachable, scoped to the org; core models, raw SQL and other modules are not', async () => {
    const orgA = await newOrg('db-a');
    const orgB = await newOrg('db-b');
    await createProject(orgA, 'only A');
    const db =
      api.app.get<PluginDb<Record<string, unknown> & { pmProject: { findMany(a: object): Promise<unknown[]> } }>>(
        PLUGIN_DB,
      );
    const ctxFor = (organizationId: string, moduleKey = KEY): ModuleContext => ({
      organizationId,
      moduleKey,
      installationId: randomUUID(),
      configuration: {},
      actor: { type: 'system' },
    });

    expect(await db.tenantClient(ctxFor(orgA.orgId)).pmProject.findMany({})).toHaveLength(1);
    expect(await db.tenantClient(ctxFor(orgB.orgId)).pmProject.findMany({})).toHaveLength(0); // scoped: B sees nothing of A
    for (const forbidden of [
      'auditLog',
      'user',
      'membership',
      'organization',
      '$queryRaw',
      '$executeRaw',
      '$transaction',
    ])
      expect(() => db.tenantClient(ctxFor(orgA.orgId))[forbidden]).toThrow(/PLUGIN_DB/);
    // a module with another prefix does not get the pm_ tables
    expect(() => db.tenantClient(ctxFor(orgA.orgId, 'reporting-analytics')).pmProject).toThrow(/PLUGIN_DB/);
  });

  it('validation: unknown fields, oversize names and malformed bodies are rejected before any write', async () => {
    const org = await newOrg('valid');
    expect((await org.owner.client.post(m(org, '/projects'), { name: '' })).status).toBe(400);
    expect((await org.owner.client.post(m(org, '/projects'), { name: 'x'.repeat(121) })).status).toBe(400);
    expect(
      (await org.owner.client.post(m(org, '/projects'), { name: 'ok', organizationId: randomUUID() })).status,
    ).toBe(400);
    expect(await api.prisma.pmProject.count({ where: { organizationId: org.orgId } })).toBe(0);
  });
});
