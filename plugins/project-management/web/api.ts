/**
 * Client of the module's HTTP API (`/api/v1/orgs/:orgId/m/project-management/**`) plus the org members list (core,
 * `members.read`) used to pick assignees. A module web part may not import the web app's internals, so this is a small
 * self-contained same-origin client; query keys live under `['tenant', orgId, 'm', 'project-management']` so the host's
 * organization-wide invalidation also refreshes them.
 */
import { API_BASE_PATH } from '@nexuscore/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { MODULE_KEY } from '../shared/constants';
import type { ProjectStatus, ProjectSummary, ProjectView, TaskStatusesView, TaskView } from '../shared/types';

export class PmApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly meta: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PmApiError';
  }
}

const org = (orgId: string) => `${API_BASE_PATH}/orgs/${encodeURIComponent(orgId)}`;
const mod = (orgId: string) => `${org(orgId)}/m/${MODULE_KEY}`;

interface Page<T> {
  items: T[];
  totalItems: number;
}

async function request(method: string, url: string, body?: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      credentials: 'same-origin',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new PmApiError(0, 'NETWORK_ERROR', 'The server could not be reached.');
  }
  if (res.status === 204) return undefined;
  type Body = {
    data?: unknown;
    meta?: { pagination?: { totalItems?: number } };
    error?: { code?: string; message?: string; meta?: Record<string, unknown> };
  };
  let parsed: Body | null = null;
  try {
    parsed = (await res.json()) as Body;
  } catch {
    // non-JSON body
  }
  if (!res.ok) {
    const error = (parsed as Body | null)?.error;
    throw new PmApiError(
      res.status,
      error?.code ?? 'INTERNAL_ERROR',
      error?.message ?? `Request failed with status ${res.status}`,
      error?.meta ?? {},
    );
  }
  return parsed;
}

const one = async <T>(method: string, url: string, body?: unknown): Promise<T> =>
  ((await request(method, url, body)) as { data: T } | undefined)?.data as T;
const page = async <T>(url: string): Promise<Page<T>> => {
  const res = (await request('GET', url)) as { data: T[]; meta?: { pagination?: { totalItems?: number } } };
  return { items: res.data, totalItems: res.meta?.pagination?.totalItems ?? res.data.length };
};
const qs = (params: Record<string, string | number | undefined>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const pmKeys = {
  root: (orgId: string) => ['tenant', orgId, 'm', MODULE_KEY] as const,
  projects: (orgId: string, query: object) => ['tenant', orgId, 'm', MODULE_KEY, 'projects', query] as const,
  project: (orgId: string, id: string) => ['tenant', orgId, 'm', MODULE_KEY, 'project', id] as const,
  tasks: (orgId: string, projectId: string) =>
    ['tenant', orgId, 'm', MODULE_KEY, 'project', projectId, 'tasks'] as const,
  statuses: (orgId: string) => ['tenant', orgId, 'm', MODULE_KEY, 'statuses'] as const,
  summary: (orgId: string) => ['tenant', orgId, 'm', MODULE_KEY, 'summary'] as const,
  members: (orgId: string) => ['tenant', orgId, 'members', 'assignees'] as const,
};

export interface ProjectsQuery {
  status?: ProjectStatus;
  q?: string;
  page: number;
  pageSize: number;
}

export function useProjects(orgId: string, query: ProjectsQuery) {
  return useQuery({
    queryKey: pmKeys.projects(orgId, query),
    queryFn: () => page<ProjectView>(`${mod(orgId)}/projects${qs({ ...query })}`),
    placeholderData: keepPreviousData,
  });
}

export const useProject = (orgId: string, projectId: string) =>
  useQuery({
    queryKey: pmKeys.project(orgId, projectId),
    queryFn: () => one<ProjectView>('GET', `${mod(orgId)}/projects/${encodeURIComponent(projectId)}`),
  });

export const useTasks = (orgId: string, projectId: string) =>
  useQuery({
    queryKey: pmKeys.tasks(orgId, projectId),
    queryFn: () => page<TaskView>(`${mod(orgId)}/projects/${encodeURIComponent(projectId)}/tasks?pageSize=100`),
  });

export const useTaskStatuses = (orgId: string) =>
  useQuery({
    queryKey: pmKeys.statuses(orgId),
    queryFn: () => one<TaskStatusesView>('GET', `${mod(orgId)}/statuses`),
    staleTime: 60_000,
  });

export const useSummary = (orgId: string) =>
  useQuery({ queryKey: pmKeys.summary(orgId), queryFn: () => one<ProjectSummary>('GET', `${mod(orgId)}/summary`) });

export interface Assignee {
  userId: string;
  name: string;
}

/** Active members for the assignee picker (core `members.read`; disabled without it). */
export const useAssignees = (orgId: string, enabled: boolean) =>
  useQuery({
    queryKey: pmKeys.members(orgId),
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<Assignee[]> => {
      const res = await page<{ status: string; user: { id: string; name: string } }>(
        `${org(orgId)}/members?pageSize=100`,
      );
      return res.items.filter((m) => m.status === 'active').map((m) => ({ userId: m.user.id, name: m.user.name }));
    },
  });

export interface TaskInput {
  title?: string;
  description?: string | null;
  status?: string;
  assigneeUserId?: string | null;
  dueAt?: string | null;
}

/** Every mutation refreshes the module's cached queries (also on failure: a 403/404 means the view is stale). */
function useModuleMutation<TVars, TData>(orgId: string, fn: (vars: TVars) => Promise<TData>) {
  const queryClient = useQueryClient();
  return useMutation<TData, PmApiError, TVars>({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: pmKeys.root(orgId) }),
  });
}

export const useCreateProject = (orgId: string) =>
  useModuleMutation(orgId, (input: { name: string; description?: string }) =>
    one<ProjectView>('POST', `${mod(orgId)}/projects`, input),
  );
export const useUpdateProject = (orgId: string) =>
  useModuleMutation(orgId, ({ id, ...input }: { id: string; name?: string; description?: string | null }) =>
    one<ProjectView>('PATCH', `${mod(orgId)}/projects/${encodeURIComponent(id)}`, input),
  );
export const useProjectAction = (orgId: string) =>
  useModuleMutation(orgId, ({ id, action }: { id: string; action: 'archive' | 'restore' }) =>
    one<ProjectView>('POST', `${mod(orgId)}/projects/${encodeURIComponent(id)}/${action}`),
  );
export const useDeleteProject = (orgId: string) =>
  useModuleMutation(orgId, (id: string) => one<void>('DELETE', `${mod(orgId)}/projects/${encodeURIComponent(id)}`));

export const useCreateTask = (orgId: string, projectId: string) =>
  useModuleMutation(orgId, (input: TaskInput & { title: string }) =>
    one<TaskView>('POST', `${mod(orgId)}/projects/${encodeURIComponent(projectId)}/tasks`, input),
  );
export const useUpdateTask = (orgId: string, projectId: string) =>
  useModuleMutation(orgId, ({ id, ...input }: TaskInput & { id: string }) =>
    one<TaskView>(
      'PATCH',
      `${mod(orgId)}/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(id)}`,
      input,
    ),
  );
export const useDeleteTask = (orgId: string, projectId: string) =>
  useModuleMutation(orgId, (id: string) =>
    one<void>('DELETE', `${mod(orgId)}/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(id)}`),
  );

/** User-facing text of a failed request. */
export function pmErrorMessage(error: unknown): string {
  if (error instanceof PmApiError) {
    switch (error.code) {
      case 'LIMIT_EXCEEDED':
        return 'Your plan’s project limit has been reached. Archive a project or upgrade your plan.';
      case 'PERMISSION_DENIED':
        return 'You do not have permission to do that.';
      case 'NOT_FOUND':
        return 'This item no longer exists.';
      case 'MODULE_NOT_ACTIVE':
        return 'Project Management is not active in this organization.';
      case 'ENTITLEMENT_REQUIRED':
        return 'Your plan does not include Project Management.';
      case 'NETWORK_ERROR':
        return error.message;
      default:
        return error.status >= 500 ? 'Something went wrong. Please try again.' : error.message;
    }
  }
  return 'Something went wrong. Please try again.';
}
