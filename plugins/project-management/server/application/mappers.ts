import type { AssigneeView, ProjectView, TaskView } from '../../shared/types.js';
import type { ProjectRow, TaskRow } from '../infrastructure/pm-client.js';

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

export const toProjectView = (row: ProjectRow): ProjectView => ({
  id: row.id,
  name: row.name,
  description: row.description,
  status: row.status,
  taskCount: row._count?.tasks ?? 0,
  createdById: row.createdById,
  archivedAt: iso(row.archivedAt),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

export const toTaskView = (row: TaskRow, assignees: ReadonlyMap<string, AssigneeView>): TaskView => ({
  id: row.id,
  projectId: row.projectId,
  title: row.title,
  description: row.description,
  status: row.status,
  assigneeUserId: row.assigneeUserId,
  assignee: row.assigneeUserId ? (assignees.get(row.assigneeUserId) ?? null) : null,
  dueAt: iso(row.dueAt),
  completedAt: iso(row.completedAt),
  createdById: row.createdById,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});
