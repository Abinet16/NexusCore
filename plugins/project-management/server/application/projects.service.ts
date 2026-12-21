import { Inject, Injectable } from '@nestjs/common';
import {
  type ModuleContext,
  PLUGIN_AUDIT,
  PLUGIN_ENTITLEMENTS,
  PLUGIN_SETTINGS,
  type PluginAudit,
  type PluginEntitlements,
  type PluginSettings,
} from '@nexuscore/plugin-sdk/server';
import { AppException, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import { PM_RESOURCE_PROJECT } from '../../shared/constants.js';
import type { ProjectSummary, ProjectView, TaskStatusesView } from '../../shared/types.js';
import { completionStatus, isWithinProjectLimit, normalizeName, taskStatusesOf } from '../domain/rules.js';
import type { CreateProjectInput, ListProjectsQuery, UpdateProjectInput } from '../dto/schemas.js';
import { ProjectManagementRepository } from '../infrastructure/pm.repository.js';
import { toProjectView } from './mappers.js';

export const LIMIT_PROJECTS = 'limit.projects';
const notFound = () => new AppException('NOT_FOUND', 'The requested resource was not found.');

/**
 * Project use cases. Tenant isolation: every read/write goes through the tenant-scoped PLUGIN_DB client, so a project of
 * another organization is indistinguishable from a missing one (404). Authorization (`@RequirePermissions`) is enforced by
 * the host guards on the controller.
 *
 * `limit.projects`: PLUGIN_ENTITLEMENTS.consume is a metered-usage API and `assertWithinLimit` relies on the billing
 * snapshot's `used` gauge, which nobody reports for projects. So the module counts its own ACTIVE projects (archived ones do
 * not consume the limit) and compares with the snapshot limit; because it cannot hold a DB lock through the SDK, a
 * concurrent create is compensated by re-counting after the insert (the loser is removed and answers LIMIT_EXCEEDED).
 */
@Injectable()
export class ProjectsService {
  constructor(
    @Inject(ProjectManagementRepository) private readonly repo: ProjectManagementRepository,
    @Inject(PLUGIN_AUDIT) private readonly audit: PluginAudit,
    @Inject(PLUGIN_ENTITLEMENTS) private readonly entitlements: PluginEntitlements,
    @Inject(PLUGIN_SETTINGS) private readonly settings: PluginSettings,
  ) {}

  async list(ctx: ModuleContext, query: ListProjectsQuery): Promise<PaginatedResult<ProjectView>> {
    const { rows, total } = await this.repo.listProjects(
      ctx,
      { ...(query.status ? { status: query.status } : {}), ...(query.q ? { q: query.q } : {}) },
      { skip: (query.page - 1) * query.pageSize, take: query.pageSize },
    );
    return paginated(rows.map(toProjectView), {
      type: 'page',
      page: query.page,
      pageSize: query.pageSize,
      totalItems: total,
      totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
    });
  }

  async get(ctx: ModuleContext, id: string): Promise<ProjectView> {
    const row = await this.repo.findProject(ctx, id);
    if (!row) throw notFound();
    return toProjectView(row);
  }

  async create(ctx: ModuleContext, input: CreateProjectInput): Promise<ProjectView> {
    const limit = await this.assertCanActivate(ctx);
    const row = await this.repo.createProject(ctx, {
      name: normalizeName(input.name),
      description: input.description ?? null,
      createdById: ctx.actor.userId!,
    });
    await this.compensateIfOverLimit(ctx, limit, row.id);
    await this.audit.record(ctx, {
      action: 'project-management.project_created',
      resourceType: PM_RESOURCE_PROJECT,
      resourceId: row.id,
      metadata: { name: row.name },
    });
    return toProjectView(row);
  }

  async update(ctx: ModuleContext, id: string, input: UpdateProjectInput): Promise<ProjectView> {
    await this.requireProject(ctx, id);
    const data: Record<string, unknown> = {};
    if (input.name !== undefined) data.name = normalizeName(input.name);
    if (input.description !== undefined) data.description = input.description;
    const row = await this.repo.updateProject(ctx, id, data);
    await this.audit.record(ctx, {
      action: 'project-management.project_updated',
      resourceType: PM_RESOURCE_PROJECT,
      resourceId: id,
      metadata: { fields: Object.keys(data) },
    });
    return toProjectView(row);
  }

  async archive(ctx: ModuleContext, id: string): Promise<ProjectView> {
    const current = await this.requireProject(ctx, id);
    if (current.status === 'ARCHIVED') return toProjectView(current);
    const row = await this.repo.updateProject(ctx, id, { status: 'ARCHIVED', archivedAt: new Date() });
    await this.audit.record(ctx, {
      action: 'project-management.project_archived',
      resourceType: PM_RESOURCE_PROJECT,
      resourceId: id,
      metadata: { name: row.name },
    });
    return toProjectView(row);
  }

  /** Restoring consumes the project limit again. */
  async restore(ctx: ModuleContext, id: string): Promise<ProjectView> {
    const current = await this.requireProject(ctx, id);
    if (current.status === 'ACTIVE') return toProjectView(current);
    await this.assertCanActivate(ctx);
    const row = await this.repo.updateProject(ctx, id, { status: 'ACTIVE', archivedAt: null });
    await this.audit.record(ctx, {
      action: 'project-management.project_restored',
      resourceType: PM_RESOURCE_PROJECT,
      resourceId: id,
      metadata: { name: row.name },
    });
    return toProjectView(row);
  }

  async remove(ctx: ModuleContext, id: string): Promise<void> {
    const current = await this.requireProject(ctx, id);
    await this.repo.deleteProject(ctx, id); // tasks go with it (FK cascade)
    await this.audit.record(ctx, {
      action: 'project-management.project_deleted',
      resourceType: PM_RESOURCE_PROJECT,
      resourceId: id,
      metadata: { name: current.name, tasks: current._count?.tasks ?? 0 },
    });
  }

  async summary(ctx: ModuleContext): Promise<ProjectSummary> {
    const [active, archived, byStatus, config, snapshot] = await Promise.all([
      this.repo.countProjects(ctx, 'ACTIVE'),
      this.repo.countProjects(ctx, 'ARCHIVED'),
      this.repo.taskCountsByStatus(ctx),
      this.settings.getConfiguration(ctx),
      this.entitlements.getSnapshot(ctx),
    ]);
    const done = completionStatus(taskStatusesOf(config));
    const completed = byStatus[done] ?? 0;
    const open = Object.entries(byStatus).reduce((n, [, c]) => n + c, 0) - completed;
    return {
      activeProjects: active,
      archivedProjects: archived,
      openTasks: open,
      completedTasks: completed,
      limit: snapshot[LIMIT_PROJECTS]?.limit ?? null,
    };
  }

  async statuses(ctx: ModuleContext): Promise<TaskStatusesView> {
    const statuses = taskStatusesOf(await this.settings.getConfiguration(ctx));
    return { statuses, completionStatus: completionStatus(statuses) };
  }

  private async requireProject(ctx: ModuleContext, id: string) {
    const row = await this.repo.findProject(ctx, id);
    if (!row) throw notFound();
    return row;
  }

  /** Feature enabled and subscription writable (fail closed), and a free slot under `limit.projects`. Returns the limit. */
  private async assertCanActivate(ctx: ModuleContext): Promise<number | null> {
    await this.entitlements.assertFeature(ctx, LIMIT_PROJECTS);
    const limit = (await this.entitlements.getSnapshot(ctx))[LIMIT_PROJECTS]?.limit ?? null;
    const current = await this.repo.countProjects(ctx, 'ACTIVE');
    if (!isWithinProjectLimit(limit, current)) this.limitExceeded(limit!, current);
    return limit;
  }

  private async compensateIfOverLimit(ctx: ModuleContext, limit: number | null, createdId: string): Promise<void> {
    if (limit === null) return;
    const current = await this.repo.countProjects(ctx, 'ACTIVE');
    if (current <= limit) return;
    await this.repo.deleteProject(ctx, createdId);
    this.limitExceeded(limit, current - 1);
  }

  private limitExceeded(limit: number, current: number): never {
    throw new AppException('LIMIT_EXCEEDED', 'Your plan limit has been reached.', {
      meta: { feature: LIMIT_PROJECTS, limit, current },
    });
  }
}
