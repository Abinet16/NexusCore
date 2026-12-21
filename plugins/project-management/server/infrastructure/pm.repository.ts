import { Inject, Injectable } from '@nestjs/common';
import { type ModuleContext, PLUGIN_DB, type PluginDb } from '@nexuscore/plugin-sdk/server';

import type { PmClient, ProjectRow, ProjectStatusDb, TaskRow } from './pm-client.js';

const WITH_COUNT = { _count: { select: { tasks: true } } };

/**
 * Data access of the module through PLUGIN_DB: a tenant-scoped client (every query is filtered by, and every write stamped
 * with, the request's organization) restricted to the `pm_` tables. A row of another organization behaves like a missing
 * row, so callers answer 404 for both.
 */
@Injectable()
export class ProjectManagementRepository {
  constructor(@Inject(PLUGIN_DB) private readonly pluginDb: PluginDb<PmClient>) {}

  private db(ctx: ModuleContext): PmClient {
    return this.pluginDb.tenantClient(ctx);
  }

  // ---- projects ----------------------------------------------------------------

  async listProjects(
    ctx: ModuleContext,
    filter: { status?: ProjectStatusDb; q?: string },
    page: { skip: number; take: number },
  ): Promise<{ rows: ProjectRow[]; total: number }> {
    const where = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.q ? { name: { contains: filter.q, mode: 'insensitive' } } : {}),
    };
    const db = this.db(ctx);
    const [rows, total] = await Promise.all([
      db.pmProject.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: page.skip,
        take: page.take,
        include: WITH_COUNT,
      }),
      db.pmProject.count({ where }),
    ]);
    return { rows, total };
  }

  findProject(ctx: ModuleContext, id: string): Promise<ProjectRow | null> {
    return this.db(ctx).pmProject.findFirst({ where: { id }, include: WITH_COUNT });
  }

  countProjects(ctx: ModuleContext, status?: ProjectStatusDb): Promise<number> {
    return this.db(ctx).pmProject.count({ where: status ? { status } : {} });
  }

  createProject(
    ctx: ModuleContext,
    data: { name: string; description: string | null; createdById: string },
  ): Promise<ProjectRow> {
    return this.db(ctx).pmProject.create({
      data: { ...data, organizationId: ctx.organizationId },
      include: WITH_COUNT,
    });
  }

  updateProject(ctx: ModuleContext, id: string, data: Record<string, unknown>): Promise<ProjectRow> {
    return this.db(ctx).pmProject.update({ where: { id }, data, include: WITH_COUNT });
  }

  deleteProject(ctx: ModuleContext, id: string): Promise<ProjectRow> {
    return this.db(ctx).pmProject.delete({ where: { id } });
  }

  // ---- tasks -------------------------------------------------------------------

  async listTasks(
    ctx: ModuleContext,
    projectId: string,
    filter: { status?: string; assigneeUserId?: string },
    page: { skip: number; take: number },
  ): Promise<{ rows: TaskRow[]; total: number }> {
    const where = {
      projectId,
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.assigneeUserId ? { assigneeUserId: filter.assigneeUserId } : {}),
    };
    const db = this.db(ctx);
    const [rows, total] = await Promise.all([
      db.pmTask.findMany({ where, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], skip: page.skip, take: page.take }),
      db.pmTask.count({ where }),
    ]);
    return { rows, total };
  }

  findTask(ctx: ModuleContext, projectId: string, taskId: string): Promise<TaskRow | null> {
    return this.db(ctx).pmTask.findFirst({ where: { id: taskId, projectId } });
  }

  createTask(ctx: ModuleContext, data: Record<string, unknown>): Promise<TaskRow> {
    return this.db(ctx).pmTask.create({ data: { ...data, organizationId: ctx.organizationId } });
  }

  updateTask(ctx: ModuleContext, taskId: string, data: Record<string, unknown>): Promise<TaskRow> {
    return this.db(ctx).pmTask.update({ where: { id: taskId }, data });
  }

  deleteTask(ctx: ModuleContext, taskId: string): Promise<TaskRow> {
    return this.db(ctx).pmTask.delete({ where: { id: taskId } });
  }

  /** Task counts by status over the whole org (dashboard summary). */
  async taskCountsByStatus(ctx: ModuleContext): Promise<Record<string, number>> {
    const rows = await this.db(ctx).pmTask.groupBy({ by: ['status'], _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.status, r._count._all]));
  }
}
