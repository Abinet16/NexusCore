/**
 * Platform administration (API-CONTRACTS §6.16). Core-domain routes (`/admin/organizations|users|modules|
 * settings|audit-logs`) are served by core-api, `/admin/billing/**` by billing-service — the same-origin
 * client addresses both through the edge rewrites. Every call is re-authorized server-side by platform role.
 */
import type {
  AddPlanPriceRequest,
  AdminInvoiceSummaryView,
  AdminInvoiceView,
  AdminListInvoicesQuery,
  AdminListOrganizationsQuery,
  AdminListPaymentsQuery,
  AdminListSubscriptionsQuery,
  AdminListUsersQuery,
  AdminOrganizationDetail,
  AdminOrganizationSummary,
  AdminPaymentView,
  AdminPlan,
  AdminSubscriptionView,
  AdminSuspendOrganizationRequest,
  AdminUpdateModuleRequest,
  AdminUserDetail,
  AdminUserStatus,
  AdminUserSummary,
  AdminVoidInvoiceRequest,
  AuditLogEntry,
  CreatePlanRequest,
  InvoiceSummaryView,
  PlanPriceView,
  SettingsMap,
  UpdatePlanRequest,
} from '@nexuscore/contracts';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { type ApiClient, apiClient, type QueryValue } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { listPage, type Page } from '../members/api';

export type { Page };

/** `GET /admin/modules` row (registry; `status` is normalised to lower case by {@link normalizeModule}). */
export interface AdminModuleSummary {
  key: string;
  name: string;
  description: string;
  category: string | null;
  status: AdminUpdateModuleRequest['status'];
  /** Only `active` modules are offered in organization catalogs and installable. */
  platformEnabled: boolean;
  isFirstParty: boolean;
  latestVersion: string | null;
  versions: string[];
  permissionCount: number;
  installationCount: number;
  updatedAt: string;
}

export const ADMIN_AUDIT_PAGE_SIZE = 25;

/** Filters of `GET /admin/audit-logs` (ISO strings; `action` already carries its trailing `*`). */
export interface AdminAuditFilters {
  action?: string;
  actorUserId?: string;
  organizationId?: string;
  resourceType?: string;
  outcome?: string;
  from?: string;
  to?: string;
}

type Query<T> = Partial<T> & Record<string, QueryValue>;
export type AdminOrganizationsQuery = Query<AdminListOrganizationsQuery>;
export type AdminUsersQuery = Query<AdminListUsersQuery>;
export type AdminSubscriptionsQuery = Query<AdminListSubscriptionsQuery>;
export type AdminPaymentsQuery = Query<AdminListPaymentsQuery>;
export type AdminInvoicesQuery = Query<AdminListInvoicesQuery>;

const id = encodeURIComponent;

const normalizeModule = (m: AdminModuleSummary): AdminModuleSummary => ({
  ...m,
  status: String(m.status).toLowerCase() as AdminModuleSummary['status'],
});

export const adminApi = (client: ApiClient = apiClient) => {
  const opt = (signal?: AbortSignal) => (signal ? { signal } : {});
  return {
    organizations: (query: AdminOrganizationsQuery, signal?: AbortSignal) =>
      listPage<AdminOrganizationSummary>(client, '/admin/organizations', query, signal),
    organization: (organizationId: string, signal?: AbortSignal) =>
      client.get<AdminOrganizationDetail>(`/admin/organizations/${id(organizationId)}`, opt(signal)),
    suspendOrganization: (organizationId: string, input: AdminSuspendOrganizationRequest) =>
      client.post<AdminOrganizationSummary>(`/admin/organizations/${id(organizationId)}/suspend`, input),
    reactivateOrganization: (organizationId: string) =>
      client.post<AdminOrganizationSummary>(`/admin/organizations/${id(organizationId)}/reactivate`, {}),

    users: (query: AdminUsersQuery, signal?: AbortSignal) =>
      listPage<AdminUserSummary>(client, '/admin/users', query, signal),
    user: (userId: string, signal?: AbortSignal) =>
      client.get<AdminUserDetail>(`/admin/users/${id(userId)}`, opt(signal)),
    disableUser: (userId: string) => client.post<AdminUserStatus>(`/admin/users/${id(userId)}/disable`, {}),
    enableUser: (userId: string) => client.post<AdminUserStatus>(`/admin/users/${id(userId)}/enable`, {}),

    plans: (includeInactive: boolean, signal?: AbortSignal) =>
      client.get<AdminPlan[]>('/admin/billing/plans', {
        query: { includeInactive: includeInactive ? 'true' : 'false' },
        ...opt(signal),
      }),
    createPlan: (input: CreatePlanRequest) =>
      client.post<AdminPlan>('/admin/billing/plans', input, { idempotencyKey: crypto.randomUUID() }),
    updatePlan: (planId: string, input: UpdatePlanRequest) =>
      client.patch<AdminPlan>(`/admin/billing/plans/${id(planId)}`, input),
    addPlanPrice: (planId: string, input: AddPlanPriceRequest) =>
      client.post<PlanPriceView>(`/admin/billing/plans/${id(planId)}/prices`, input, {
        idempotencyKey: crypto.randomUUID(),
      }),
    deactivatePrice: (priceId: string) =>
      client.post<PlanPriceView>(`/admin/billing/plan-prices/${id(priceId)}/deactivate`, {}),

    subscriptions: (query: AdminSubscriptionsQuery, signal?: AbortSignal) =>
      listPage<AdminSubscriptionView>(client, '/admin/billing/subscriptions', query, signal),
    payments: (query: AdminPaymentsQuery, signal?: AbortSignal) =>
      listPage<AdminPaymentView>(client, '/admin/billing/payments', query, signal),
    payment: (paymentId: string, signal?: AbortSignal) =>
      client.get<AdminPaymentView>(`/admin/billing/payments/${id(paymentId)}`, opt(signal)),
    invoices: (query: AdminInvoicesQuery, signal?: AbortSignal) =>
      listPage<AdminInvoiceSummaryView>(client, '/admin/billing/invoices', query, signal),
    invoice: (invoiceId: string, signal?: AbortSignal) =>
      client.get<AdminInvoiceView>(`/admin/billing/invoices/${id(invoiceId)}`, opt(signal)),
    voidInvoice: (invoiceId: string, input: AdminVoidInvoiceRequest) =>
      client.post<InvoiceSummaryView>(`/admin/billing/invoices/${id(invoiceId)}/void`, input),

    modules: async (signal?: AbortSignal) =>
      (await client.get<AdminModuleSummary[]>('/admin/modules', opt(signal))).map(normalizeModule),
    setModuleStatus: (moduleKey: string, input: AdminUpdateModuleRequest) =>
      client.patch<{ key: string; status: string }>(`/admin/modules/${id(moduleKey)}`, input),

    settings: (signal?: AbortSignal) => client.get<SettingsMap>('/admin/settings', opt(signal)),
    updateSettings: (patch: SettingsMap) => client.patch<SettingsMap>('/admin/settings', patch),

    auditLogs: async (filters: AdminAuditFilters, cursor: string | null, signal?: AbortSignal) => {
      const res = await client.list<AuditLogEntry>('/admin/audit-logs', {
        query: { ...filters, limit: ADMIN_AUDIT_PAGE_SIZE, ...(cursor ? { cursor } : {}) },
        ...opt(signal),
      });
      const p = res.meta.pagination;
      return { items: res.data, nextCursor: p.type === 'cursor' ? p.nextCursor : null };
    },
  };
};

const api = adminApi();

function usePaged<T>(
  area: string,
  query: Record<string, QueryValue>,
  fetcher: (signal: AbortSignal) => Promise<Page<T>>,
) {
  return useQuery({
    queryKey: queryKeys.admin.list(area, query),
    queryFn: ({ signal }) => fetcher(signal),
    placeholderData: keepPreviousData,
  });
}

/** Admin mutation: whatever it changes, every cached admin query is refetched afterwards. */
function useAdminMutation<TData, TVariables>(fn: (variables: TVariables) => Promise<TData>) {
  const queryClient = useQueryClient();
  return useMutation<TData, unknown, TVariables>({
    mutationFn: fn,
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.admin.all }),
  });
}

// organizations
export const useAdminOrganizations = (query: AdminOrganizationsQuery) =>
  usePaged('organizations', query, (s) => api.organizations(query, s));
export const useAdminOrganization = (organizationId: string | null) =>
  useQuery({
    queryKey: queryKeys.admin.detail('organizations', organizationId ?? ''),
    queryFn: ({ signal }) => api.organization(organizationId!, signal),
    enabled: organizationId !== null,
  });
export const useSuspendOrganization = () =>
  useAdminMutation((v: { organizationId: string; reason: string }) =>
    api.suspendOrganization(v.organizationId, { reason: v.reason }),
  );
export const useReactivateOrganization = () =>
  useAdminMutation((organizationId: string) => api.reactivateOrganization(organizationId));

// users
export const useAdminUsers = (query: AdminUsersQuery) => usePaged('users', query, (s) => api.users(query, s));
export const useAdminUser = (userId: string | null) =>
  useQuery({
    queryKey: queryKeys.admin.detail('users', userId ?? ''),
    queryFn: ({ signal }) => api.user(userId!, signal),
    enabled: userId !== null,
  });
export const useDisableUser = () => useAdminMutation((userId: string) => api.disableUser(userId));
export const useEnableUser = () => useAdminMutation((userId: string) => api.enableUser(userId));

// plans
export const useAdminPlans = (includeInactive: boolean) =>
  useQuery({
    queryKey: queryKeys.admin.plans(includeInactive),
    queryFn: ({ signal }) => api.plans(includeInactive, signal),
  });
export const useCreatePlan = () => useAdminMutation((input: CreatePlanRequest) => api.createPlan(input));
export const useUpdatePlan = () =>
  useAdminMutation((v: { planId: string; input: UpdatePlanRequest }) => api.updatePlan(v.planId, v.input));
export const useAddPlanPrice = () =>
  useAdminMutation((v: { planId: string; input: AddPlanPriceRequest }) => api.addPlanPrice(v.planId, v.input));
export const useDeactivatePrice = () => useAdminMutation((priceId: string) => api.deactivatePrice(priceId));

// subscriptions, payments, invoices
export const useAdminSubscriptions = (query: AdminSubscriptionsQuery) =>
  usePaged('subscriptions', query, (s) => api.subscriptions(query, s));
export const useAdminPayments = (query: AdminPaymentsQuery) =>
  usePaged('payments', query, (s) => api.payments(query, s));
export const useAdminPayment = (paymentId: string | null) =>
  useQuery({
    queryKey: queryKeys.admin.detail('payments', paymentId ?? ''),
    queryFn: ({ signal }) => api.payment(paymentId!, signal),
    enabled: paymentId !== null,
  });
export const useAdminInvoices = (query: AdminInvoicesQuery) =>
  usePaged('invoices', query, (s) => api.invoices(query, s));
export const useAdminInvoice = (invoiceId: string | null) =>
  useQuery({
    queryKey: queryKeys.admin.detail('invoices', invoiceId ?? ''),
    queryFn: ({ signal }) => api.invoice(invoiceId!, signal),
    enabled: invoiceId !== null,
  });
export const useVoidInvoice = () =>
  useAdminMutation((v: { invoiceId: string; reason?: string }) =>
    api.voidInvoice(v.invoiceId, v.reason ? { reason: v.reason } : {}),
  );

// modules, settings, audit
export const useAdminModules = () =>
  useQuery({ queryKey: queryKeys.admin.modules(), queryFn: ({ signal }) => api.modules(signal) });
export const useSetModuleStatus = () =>
  useAdminMutation((v: { moduleKey: string; status: AdminUpdateModuleRequest['status'] }) =>
    api.setModuleStatus(v.moduleKey, { status: v.status }),
  );
export const useAdminSettings = () =>
  useQuery({ queryKey: queryKeys.admin.settings(), queryFn: ({ signal }) => api.settings(signal) });
export const useUpdateAdminSettings = () => useAdminMutation((patch: SettingsMap) => api.updateSettings(patch));
export const useAdminAuditLogs = (filters: AdminAuditFilters) =>
  useInfiniteQuery({
    queryKey: queryKeys.admin.auditLogs(filters),
    queryFn: ({ pageParam, signal }) => api.auditLogs(filters, pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
