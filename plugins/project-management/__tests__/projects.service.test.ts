import 'reflect-metadata';

import type { ModuleContext, PluginAudit, PluginEntitlements, PluginSettings } from '@nexuscore/plugin-sdk/server';

import { ProjectsService } from '../server/application/projects.service';
import type { ProjectRow } from '../server/infrastructure/pm-client';
import type { ProjectManagementRepository } from '../server/infrastructure/pm.repository';

const ctx: ModuleContext = {
  organizationId: 'org-1',
  moduleKey: 'project-management',
  installationId: 'i1',
  configuration: {},
  actor: { type: 'user', userId: 'u1' },
};
const row = (over: Partial<ProjectRow> = {}): ProjectRow => ({
  id: 'p1',
  organizationId: 'org-1',
  name: 'P',
  description: null,
  status: 'ACTIVE',
  createdById: 'u1',
  archivedAt: null,
  createdAt: new Date('2026-12-21'),
  updatedAt: new Date('2026-12-21'),
  _count: { tasks: 0 },
  ...over,
});

function setup(opts: { limit: number | null; active: number[] }) {
  const counts = [...opts.active];
  const repo = {
    countProjects: jest.fn(async () => counts.shift() ?? opts.active[opts.active.length - 1]!),
    createProject: jest.fn(async () => row()),
    deleteProject: jest.fn(async () => row()),
    findProject: jest.fn(async () => row({ status: 'ARCHIVED' })),
    updateProject: jest.fn(async () => row()),
  };
  const audit: PluginAudit = { record: jest.fn(async () => undefined) };
  const entitlements = {
    assertFeature: jest.fn(async () => undefined),
    getSnapshot: jest.fn(async () => ({ 'limit.projects': { enabled: true, limit: opts.limit } })),
  } as unknown as PluginEntitlements;
  const settings = { getConfiguration: jest.fn(async () => ({})) } as unknown as PluginSettings;
  const service = new ProjectsService(repo as unknown as ProjectManagementRepository, audit, entitlements, settings);
  return { service, repo, audit, entitlements };
}

describe('ProjectsService limit.projects (count-vs-limit)', () => {
  it('creates below the limit and audits', async () => {
    const { service, repo, audit } = setup({ limit: 2, active: [1, 2] });
    await expect(service.create(ctx, { name: 'x' })).resolves.toMatchObject({ id: 'p1' });
    expect(repo.createProject).toHaveBeenCalledWith(ctx, { name: 'x', description: null, createdById: 'u1' });
    expect(audit.record).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ action: 'project-management.project_created' }),
    );
  });

  it('refuses at the limit with LIMIT_EXCEEDED and creates nothing', async () => {
    const { service, repo } = setup({ limit: 2, active: [2] });
    await expect(service.create(ctx, { name: 'x' })).rejects.toMatchObject({
      code: 'LIMIT_EXCEEDED',
      meta: { feature: 'limit.projects', limit: 2, current: 2 },
    });
    expect(repo.createProject).not.toHaveBeenCalled();
  });

  it('unlimited (null) never refuses', async () => {
    const { service } = setup({ limit: null, active: [10_000] });
    await expect(service.create(ctx, { name: 'x' })).resolves.toBeDefined();
  });

  it('a concurrent create that overshoots is rolled back', async () => {
    const { service, repo } = setup({ limit: 1, active: [0, 2] }); // pre-check sees 0, post-insert count sees 2
    await expect(service.create(ctx, { name: 'x' })).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    expect(repo.deleteProject).toHaveBeenCalledWith(ctx, 'p1');
  });

  it('restoring an archived project re-checks the limit', async () => {
    const { service, repo } = setup({ limit: 1, active: [1] });
    await expect(service.restore(ctx, 'p1')).rejects.toMatchObject({ code: 'LIMIT_EXCEEDED' });
    expect(repo.updateProject).not.toHaveBeenCalled();
  });

  it('fails closed when the feature is not enabled', async () => {
    const { service, entitlements } = setup({ limit: null, active: [0] });
    (entitlements.assertFeature as jest.Mock).mockRejectedValueOnce(
      Object.assign(new Error('no'), { code: 'ENTITLEMENT_REQUIRED' }),
    );
    await expect(service.create(ctx, { name: 'x' })).rejects.toMatchObject({ code: 'ENTITLEMENT_REQUIRED' });
  });
});
