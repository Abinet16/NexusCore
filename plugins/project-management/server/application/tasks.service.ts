import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  type ModuleContext,
  PLUGIN_AUDIT,
  PLUGIN_EVENTS,
  PLUGIN_MEMBERS,
  PLUGIN_NOTIFICATIONS,
  PLUGIN_SETTINGS,
  type PluginAudit,
  type PluginEvents,
  type PluginMembers,
  type PluginNotifications,
  type PluginSettings,
} from '@nexuscore/plugin-sdk/server';
import { AppException, paginated, type PaginatedResult } from '@nexuscore/service-kit';

import { PM_EVENTS } from '../../shared/constants.js';
import type { AssigneeView, TaskView } from '../../shared/types.js';
import { completionTransition, initialStatus, isKnownStatus, taskStatusesOf } from '../domain/rules.js';
import type { CreateTaskInput, ListTasksQuery, UpdateTaskInput } from '../dto/schemas.js';
import type { TaskRow } from '../infrastructure/pm-client.js';
import { ProjectManagementRepository } from '../infrastructure/pm.repository.js';
import { toTaskView } from './mappers.js';

const notFound = () => new AppException('NOT_FOUND', 'The requested resource was not found.');
const TASK_RESOURCE = 'project-management.task';

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    @Inject(ProjectManagementRepository) private readonly repo: ProjectManagementRepository,
    @Inject(PLUGIN_AUDIT) private readonly audit: PluginAudit,
    @Inject(PLUGIN_SETTINGS) private readonly settings: PluginSettings,
    @Inject(PLUGIN_MEMBERS) private readonly members: PluginMembers,
    @Inject(PLUGIN_NOTIFICATIONS) private readonly notifications: PluginNotifications,
    @Inject(PLUGIN_EVENTS) private readonly events: PluginEvents,
  ) {}

  async list(ctx: ModuleContext, projectId: string, query: ListTasksQuery): Promise<PaginatedResult<TaskView>> {
    await this.requireProject(ctx, projectId);
    const { rows, total } = await this.repo.listTasks(
      ctx,
      projectId,
      {
        ...(query.status ? { status: query.status } : {}),
        ...(query.assigneeUserId ? { assigneeUserId: query.assigneeUserId } : {}),
      },
      { skip: (query.page - 1) * query.pageSize, take: query.pageSize },
    );
    const assignees = await this.assigneesOf(ctx, rows);
    return paginated(
      rows.map((r) => toTaskView(r, assignees)),
      {
        type: 'page',
        page: query.page,
        pageSize: query.pageSize,
        totalItems: total,
        totalPages: Math.max(1, Math.ceil(total / query.pageSize)),
      },
    );
  }

  async create(ctx: ModuleContext, projectId: string, input: CreateTaskInput): Promise<TaskView> {
    const project = await this.requireProject(ctx, projectId);
    if (project.status === 'ARCHIVED') throw this.archived();
    const statuses = taskStatusesOf(await this.settings.getConfiguration(ctx));
    const status = input.status ?? initialStatus(statuses);
    this.assertStatus(statuses, status);
    if (input.assigneeUserId) await this.assertAssignable(ctx, input.assigneeUserId);
    const now = new Date();
    const { completedAt } = completionTransition(statuses, { status: '', completedAt: null }, status, now);
    const row = await this.repo.createTask(ctx, {
      projectId,
      title: input.title,
      description: input.description ?? null,
      status,
      assigneeUserId: input.assigneeUserId ?? null,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
      completedAt,
      createdById: ctx.actor.userId!,
    });
    await this.audit.record(ctx, {
      action: 'project-management.task_created',
      resourceType: TASK_RESOURCE,
      resourceId: row.id,
      metadata: { projectId, title: row.title, status },
    });
    if (row.assigneeUserId) await this.notifyAssigned(ctx, row, project.name);
    const assignees = await this.assigneesOf(ctx, [row]);
    return toTaskView(row, assignees);
  }

  async update(ctx: ModuleContext, projectId: string, taskId: string, input: UpdateTaskInput): Promise<TaskView> {
    const project = await this.requireProject(ctx, projectId);
    const current = await this.repo.findTask(ctx, projectId, taskId);
    if (!current) throw notFound();
    if (project.status === 'ARCHIVED') throw this.archived();
    const statuses = taskStatusesOf(await this.settings.getConfiguration(ctx));

    const data: Record<string, unknown> = {};
    if (input.title !== undefined) data.title = input.title;
    if (input.description !== undefined) data.description = input.description;
    if (input.dueAt !== undefined) data.dueAt = input.dueAt ? new Date(input.dueAt) : null;
    let completedNow = false;
    if (input.status !== undefined && input.status !== current.status) {
      this.assertStatus(statuses, input.status);
      const t = completionTransition(statuses, current, input.status, new Date());
      data.status = input.status;
      data.completedAt = t.completedAt;
      completedNow = t.completedNow;
    }
    const reassigned = input.assigneeUserId !== undefined && input.assigneeUserId !== current.assigneeUserId;
    if (reassigned) {
      if (input.assigneeUserId) await this.assertAssignable(ctx, input.assigneeUserId);
      data.assigneeUserId = input.assigneeUserId;
    }

    const row = await this.repo.updateTask(ctx, taskId, data);
    await this.audit.record(ctx, {
      action: 'project-management.task_updated',
      resourceType: TASK_RESOURCE,
      resourceId: taskId,
      metadata: {
        projectId,
        fields: Object.keys(data),
        ...(data.status ? { from: current.status, to: row.status } : {}),
        ...(reassigned ? { assigneeUserId: row.assigneeUserId } : {}),
      },
    });
    if (completedNow)
      await this.events.emit(
        PM_EVENTS.TASK_COMPLETED,
        { projectId, taskId, completedByUserId: ctx.actor.userId ?? null },
        ctx,
      );
    if (reassigned && row.assigneeUserId) await this.notifyAssigned(ctx, row, project.name);
    const assignees = await this.assigneesOf(ctx, [row]);
    return toTaskView(row, assignees);
  }

  async remove(ctx: ModuleContext, projectId: string, taskId: string): Promise<void> {
    await this.requireProject(ctx, projectId);
    const current = await this.repo.findTask(ctx, projectId, taskId);
    if (!current) throw notFound();
    await this.repo.deleteTask(ctx, taskId);
    await this.audit.record(ctx, {
      action: 'project-management.task_deleted',
      resourceType: TASK_RESOURCE,
      resourceId: taskId,
      metadata: { projectId, title: current.title },
    });
  }

  private async requireProject(ctx: ModuleContext, id: string) {
    const row = await this.repo.findProject(ctx, id);
    if (!row) throw notFound();
    return row;
  }

  private archived() {
    return new AppException(
      'BUSINESS_RULE_VIOLATION',
      'Tasks of an archived project cannot be changed. Restore the project first.',
    );
  }

  private assertStatus(statuses: readonly string[], status: string): void {
    if (!isKnownStatus(statuses, status))
      throw new AppException('VALIDATION_FAILED', `Unknown task status "${status}".`, {
        details: [{ field: 'status', code: 'invalid', message: `Allowed: ${statuses.join(', ')}` }],
      });
  }

  /** Assignees must be ACTIVE members of the organization (PLUGIN_MEMBERS is organization-scoped). */
  private async assertAssignable(ctx: ModuleContext, userId: string): Promise<void> {
    const found = await this.members.getMembers(ctx, [userId]);
    if (found.length === 0)
      throw new AppException('VALIDATION_FAILED', 'The assignee is not an active member of this organization.', {
        details: [{ field: 'assigneeUserId', code: 'invalid', message: 'Not an active member' }],
      });
  }

  private async assigneesOf(ctx: ModuleContext, rows: TaskRow[]): Promise<Map<string, AssigneeView>> {
    const ids = [...new Set(rows.map((r) => r.assigneeUserId).filter((id): id is string => !!id))];
    if (ids.length === 0) return new Map();
    const members = await this.members.getMembers(ctx, ids);
    return new Map(members.map((m) => [m.id, { id: m.id, name: m.name, avatarUrl: m.avatarUrl ?? null }]));
  }

  /** Best effort: a failed notification never fails the (already committed) task change. */
  private async notifyAssigned(ctx: ModuleContext, task: TaskRow, projectName: string): Promise<void> {
    if (!task.assigneeUserId || task.assigneeUserId === ctx.actor.userId) return;
    try {
      await this.notifications.notify([task.assigneeUserId], {
        type: 'project-management.task_assigned',
        title: 'A task was assigned to you',
        body: `${task.title} (${projectName})`,
        data: { projectId: task.projectId, taskId: task.id },
      });
    } catch (error) {
      this.logger.warn(
        `task assignment notification failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
