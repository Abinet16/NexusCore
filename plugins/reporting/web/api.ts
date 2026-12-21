/**
 * Client of the module's HTTP API (`/api/v1/orgs/:orgId/m/reporting-analytics/**`). A module web part may not import the
 * web app's internals, so this is a small self-contained same-origin client; query keys live under
 * `['tenant', orgId, 'm', 'reporting-analytics']` so the host's organization-wide invalidation also refreshes them.
 */
import { API_BASE_PATH } from '@nexuscore/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { MODULE_KEY, type ReportKind } from '../shared/constants';
import type { OverviewView, SavedReportView } from '../shared/types';

export class RaApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly meta: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'RaApiError';
  }
}

const mod = (orgId: string) => `${API_BASE_PATH}/orgs/${encodeURIComponent(orgId)}/m/${MODULE_KEY}`;

async function send(method: string, url: string, body?: unknown): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      credentials: 'same-origin',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch {
    throw new RaApiError(0, 'NETWORK_ERROR', 'The server could not be reached.');
  }
  if (res.ok) return res;
  type Body = { error?: { code?: string; message?: string; meta?: Record<string, unknown> } };
  let parsed: Body | null = null;
  try {
    parsed = (await res.json()) as Body;
  } catch {
    // non-JSON body
  }
  throw new RaApiError(
    res.status,
    parsed?.error?.code ?? 'INTERNAL_ERROR',
    parsed?.error?.message ?? `Request failed with status ${res.status}`,
    parsed?.error?.meta ?? {},
  );
}

async function one<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await send(method, url, body);
  if (res.status === 204) return undefined as T;
  return ((await res.json()) as { data: T }).data;
}

export const raKeys = {
  root: (orgId: string) => ['tenant', orgId, 'm', MODULE_KEY] as const,
  overview: (orgId: string, days: number | undefined) =>
    ['tenant', orgId, 'm', MODULE_KEY, 'overview', days ?? 'default'] as const,
  reports: (orgId: string) => ['tenant', orgId, 'm', MODULE_KEY, 'reports'] as const,
};

/** `days` omitted = the org's configured default range. */
export const useOverview = (orgId: string, days?: number) =>
  useQuery({
    queryKey: raKeys.overview(orgId, days),
    queryFn: () => one<OverviewView>('GET', `${mod(orgId)}/overview${days ? `?days=${days}` : ''}`),
    retry: (count, error) => !(error instanceof RaApiError && error.status < 500) && count < 2,
  });

export const useSavedReports = (orgId: string) =>
  useQuery({ queryKey: raKeys.reports(orgId), queryFn: () => one<SavedReportView[]>('GET', `${mod(orgId)}/reports`) });

function useModuleMutation<TVars, TData>(orgId: string, fn: (vars: TVars) => Promise<TData>) {
  const queryClient = useQueryClient();
  return useMutation<TData, RaApiError, TVars>({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: raKeys.reports(orgId) }),
  });
}

export const useCreateReport = (orgId: string) =>
  useModuleMutation(orgId, (input: { name: string; kind: ReportKind; rangeDays: number }) =>
    one<SavedReportView>('POST', `${mod(orgId)}/reports`, input),
  );
export const useDeleteReport = (orgId: string) =>
  useModuleMutation(orgId, (id: string) => one<void>('DELETE', `${mod(orgId)}/reports/${encodeURIComponent(id)}`));

/** Fetches a CSV export and hands it to the browser as a download (errors surface as {@link RaApiError}). */
export async function downloadCsv(orgId: string, target: { reportId: string } | { kind: ReportKind; days: number }) {
  const url =
    'reportId' in target
      ? `${mod(orgId)}/reports/${encodeURIComponent(target.reportId)}/export`
      : `${mod(orgId)}/export?kind=${target.kind}&days=${target.days}`;
  const res = await send('GET', url);
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'report.csv';
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

/** User-facing text of a failed request. */
export function raErrorMessage(error: unknown): string {
  if (error instanceof RaApiError) {
    switch (error.code) {
      case 'ENTITLEMENT_REQUIRED':
        return error.meta.feature === 'flag.advanced_reporting'
          ? 'Advanced reporting is not included in your plan. Upgrade to use ranges over 30 days and CSV export.'
          : 'Your plan does not include Reporting & Analytics.';
      case 'SUBSCRIPTION_INACTIVE':
        return 'Your subscription is suspended, so this action is unavailable.';
      case 'PERMISSION_DENIED':
        return 'You do not have permission to do that.';
      case 'NOT_FOUND':
        return 'This item no longer exists.';
      case 'MODULE_NOT_ACTIVE':
        return 'Reporting & Analytics is not active in this organization.';
      case 'BUSINESS_RULE_VIOLATION':
      case 'VALIDATION_FAILED':
        return error.message;
      case 'NETWORK_ERROR':
        return error.message;
      default:
        return error.status >= 500 ? 'Something went wrong. Please try again.' : error.message;
    }
  }
  return 'Something went wrong. Please try again.';
}

export const isUpgradeError = (error: unknown): boolean =>
  error instanceof RaApiError &&
  error.code === 'ENTITLEMENT_REQUIRED' &&
  error.meta.feature === 'flag.advanced_reporting';
