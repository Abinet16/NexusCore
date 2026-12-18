/**
 * Audit log viewer + CSV export (API-CONTRACTS §6.13): `GET /orgs/:orgId/audit-logs` [cursor],
 * `POST …/exports` (202, needs `flag.audit_export`), `GET …/exports/:id` (poll), download link.
 */
import type { AuditExportView, AuditLogEntry } from '@nexuscore/contracts';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { useTenantMutation } from '../workspace/use-tenant-mutation';

export const AUDIT_PAGE_SIZE = 25;

/** Filters as sent to the API (ISO strings for the range; `action` already carries its trailing `*`). */
export interface AuditFilters {
  action?: string;
  actorUserId?: string;
  resourceType?: string;
  from?: string;
  to?: string;
}

const base = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}/audit-logs`;

export const auditApi = (client: ApiClient = apiClient) => ({
  list: async (orgId: string, filters: AuditFilters, cursor: string | null, signal?: AbortSignal) => {
    const res = await client.list<AuditLogEntry>(base(orgId), {
      query: { ...filters, limit: AUDIT_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
      ...(signal ? { signal } : {}),
    });
    const p = res.meta.pagination;
    return { items: res.data, nextCursor: p.type === 'cursor' ? p.nextCursor : null };
  },
  requestExport: (orgId: string, filters: AuditFilters) =>
    client.post<AuditExportView>(`${base(orgId)}/exports`, filters),
  getExport: (orgId: string, exportId: string, signal?: AbortSignal) =>
    client.get<AuditExportView>(`${base(orgId)}/exports/${encodeURIComponent(exportId)}`, signal ? { signal } : {}),
});

export const auditExportDownloadUrl = (orgId: string, exportId: string) =>
  `/api/v1${base(orgId)}/exports/${encodeURIComponent(exportId)}/download`;

const api = auditApi();

export const useAuditLogs = (orgId: string, filters: AuditFilters) =>
  useInfiniteQuery({
    queryKey: queryKeys.tenant.auditLogs(orgId, filters),
    queryFn: ({ pageParam, signal }) => api.list(orgId, filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });

export const useRequestAuditExport = (orgId: string) =>
  useTenantMutation(orgId, (filters: AuditFilters) => api.requestExport(orgId, filters));

/** Polls an export every 2 s until it is `completed` or `failed`. */
export const useAuditExport = (orgId: string, exportId: string | null) =>
  useQuery({
    queryKey: queryKeys.tenant.auditExport(orgId, exportId ?? ''),
    queryFn: ({ signal }) => api.getExport(orgId, exportId!, signal),
    enabled: Boolean(exportId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'completed' || status === 'failed' ? false : 2000;
    },
  });
