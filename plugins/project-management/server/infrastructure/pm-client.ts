/**
 * Structural view of the tenant-scoped, module-restricted Prisma client behind PLUGIN_DB (`pmProject` / `pmTask` only —
 * core restricts every other model). Modules never import Prisma, so the delegate methods this module uses are typed here.
 * The client is already scoped to the request's organization (reads filtered, writes stamped); the repository still passes
 * `organizationId` explicitly where a row is created.
 */
export type ProjectStatusDb = 'ACTIVE' | 'ARCHIVED';

export interface ProjectRow {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  status: ProjectStatusDb;
  createdById: string;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  _count?: { tasks: number };
}

export interface TaskRow {
  id: string;
  organizationId: string;
  projectId: string;
  title: string;
  description: string | null;
  status: string;
  assigneeUserId: string | null;
  dueAt: Date | null;
  completedAt: Date | null;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
}

type Where = Record<string, unknown>;

export interface PmProjectDelegate {
  findMany(args: {
    where?: Where;
    orderBy?: unknown;
    skip?: number;
    take?: number;
    include?: unknown;
  }): Promise<ProjectRow[]>;
  findFirst(args: { where?: Where; include?: unknown }): Promise<ProjectRow | null>;
  count(args?: { where?: Where }): Promise<number>;
  create(args: { data: Record<string, unknown>; include?: unknown }): Promise<ProjectRow>;
  update(args: { where: Where; data: Record<string, unknown>; include?: unknown }): Promise<ProjectRow>;
  delete(args: { where: Where }): Promise<ProjectRow>;
}

export interface PmTaskDelegate {
  findMany(args: { where?: Where; orderBy?: unknown; skip?: number; take?: number }): Promise<TaskRow[]>;
  findFirst(args: { where?: Where }): Promise<TaskRow | null>;
  count(args?: { where?: Where }): Promise<number>;
  groupBy(args: {
    by: string[];
    where?: Where;
    _count: { _all: true };
  }): Promise<{ status: string; _count: { _all: number } }[]>;
  create(args: { data: Record<string, unknown> }): Promise<TaskRow>;
  update(args: { where: Where; data: Record<string, unknown> }): Promise<TaskRow>;
  delete(args: { where: Where }): Promise<TaskRow>;
}

export interface PmClient {
  pmProject: PmProjectDelegate;
  pmTask: PmTaskDelegate;
}
