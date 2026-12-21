/** Wire shapes of the module's HTTP API (`/api/v1/orgs/:orgId/m/project-management/**`), shared by server and web. */

export const PROJECT_STATUSES = ['ACTIVE', 'ARCHIVED'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export interface ProjectView {
  id: string;
  name: string;
  description: string | null;
  status: ProjectStatus;
  taskCount: number;
  createdById: string;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AssigneeView {
  id: string;
  name: string;
  avatarUrl: string | null;
}

export interface TaskView {
  id: string;
  projectId: string;
  title: string;
  description: string | null;
  status: string;
  assigneeUserId: string | null;
  assignee: AssigneeView | null;
  dueAt: string | null;
  completedAt: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

/** `GET /summary` — figures for the dashboard widget. */
export interface ProjectSummary {
  activeProjects: number;
  archivedProjects: number;
  openTasks: number;
  completedTasks: number;
  limit: number | null;
}

/** Task statuses configured for the org (`GET /statuses`). */
export interface TaskStatusesView {
  statuses: string[];
  completionStatus: string;
}
