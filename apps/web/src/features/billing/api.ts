/**
 * Plans and subscription (API-CONTRACTS §6.9, billing-service). Phase 5: change-plan needs no payment.
 * Mutations go through {@link useTenantMutation}; billing paths are routed to billing-service by the edge.
 */
import type {
  ChangePlanRequest,
  PayInvoiceRequest,
  BillingProfileInput,
  BillingProfileView,
  ChangePlanResponse,
  CheckoutResponse,
  InvoiceSummaryView,
  InvoiceView,
  PaymentMethodSetupResponse,
  PaymentMethodView,
  PaymentView,
  PlanWithPrices,
  PublicPlan,
  SubscriptionView,
  UsageRecordView,
  UsageSummary,
} from '@nexuscore/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { useTenantMutation } from '../workspace/use-tenant-mutation';

export const USAGE_RECORDS_LIMIT = 10;

const billing = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}/billing`;

export const billingApi = (client: ApiClient = apiClient) => ({
  publicPlans: (signal?: AbortSignal) => client.get<PublicPlan[]>('/public/plans', signal ? { signal } : {}),
  plans: (orgId: string, signal?: AbortSignal) =>
    client.get<PlanWithPrices[]>(`${billing(orgId)}/plans`, signal ? { signal } : {}),
  subscription: (orgId: string, signal?: AbortSignal) =>
    client.get<SubscriptionView | null>(`${billing(orgId)}/subscription`, signal ? { signal } : {}),
  usage: (orgId: string, signal?: AbortSignal) =>
    client.get<UsageSummary[]>(`${billing(orgId)}/usage`, signal ? { signal } : {}),
  usageRecords: async (orgId: string, cursor: string | null, signal?: AbortSignal) => {
    const res = await client.list<UsageRecordView>(`${billing(orgId)}/usage/records`, {
      query: { limit: USAGE_RECORDS_LIMIT, ...(cursor ? { cursor } : {}) },
      ...(signal ? { signal } : {}),
    });
    const p = res.meta.pagination;
    return { items: res.data, nextCursor: p.type === 'cursor' ? p.nextCursor : null };
  },
  changePlan: (orgId: string, input: ChangePlanRequest) =>
    client.post<ChangePlanResponse>(`${billing(orgId)}/subscription/change-plan`, input, {
      idempotencyKey: crypto.randomUUID(),
    }),
});

export const INVOICES_PAGE_SIZE = 10;

export interface PageResult<T> {
  items: T[];
  total: number;
}

async function pageOf<T>(client: ApiClient, path: string, page: number, signal?: AbortSignal): Promise<PageResult<T>> {
  const res = await client.list<T>(path, {
    query: { page, pageSize: INVOICES_PAGE_SIZE },
    ...(signal ? { signal } : {}),
  });
  const p = res.meta.pagination;
  return { items: res.data, total: p.type === 'page' ? p.totalItems : res.data.length };
}

export const invoicePdfUrl = (orgId: string, invoiceId: string) =>
  `/api/v1${billing(orgId)}/invoices/${encodeURIComponent(invoiceId)}/pdf`;

/** Invoices, payments, saved payment methods and the billing profile (P6). */
export const billingPaymentsApi = (client: ApiClient = apiClient) => ({
  invoices: (orgId: string, page: number, signal?: AbortSignal) =>
    pageOf<InvoiceSummaryView>(client, `${billing(orgId)}/invoices`, page, signal),
  invoice: (orgId: string, invoiceId: string, signal?: AbortSignal) =>
    client.get<InvoiceView>(`${billing(orgId)}/invoices/${encodeURIComponent(invoiceId)}`, signal ? { signal } : {}),
  payInvoice: (orgId: string, invoiceId: string, input: PayInvoiceRequest) =>
    client.post<CheckoutResponse>(`${billing(orgId)}/invoices/${encodeURIComponent(invoiceId)}/pay`, input, {
      idempotencyKey: crypto.randomUUID(),
    }),
  payments: (orgId: string, page: number, signal?: AbortSignal) =>
    pageOf<PaymentView>(client, `${billing(orgId)}/payments`, page, signal),
  paymentMethods: (orgId: string, signal?: AbortSignal) =>
    client.get<PaymentMethodView[]>(`${billing(orgId)}/payment-methods`, signal ? { signal } : {}),
  setupPaymentMethod: (orgId: string) =>
    client.post<PaymentMethodSetupResponse>(
      `${billing(orgId)}/payment-methods/setup`,
      {},
      { idempotencyKey: crypto.randomUUID() },
    ),
  setDefaultPaymentMethod: (orgId: string, id: string) =>
    client.post<PaymentMethodView>(`${billing(orgId)}/payment-methods/${encodeURIComponent(id)}/default`, {}),
  removePaymentMethod: (orgId: string, id: string) =>
    client.delete(`${billing(orgId)}/payment-methods/${encodeURIComponent(id)}`),
  profile: (orgId: string, signal?: AbortSignal) =>
    client.get<BillingProfileView>(`${billing(orgId)}/profile`, signal ? { signal } : {}),
  updateProfile: (orgId: string, input: BillingProfileInput) =>
    client.put<BillingProfileView>(`${billing(orgId)}/profile`, input),
});

const api = billingApi();
const paymentsApi = billingPaymentsApi();

export const useInvoices = (orgId: string, page: number) =>
  useQuery({
    queryKey: queryKeys.tenant.invoices(orgId, page),
    queryFn: ({ signal }) => paymentsApi.invoices(orgId, page, signal),
    placeholderData: keepPreviousData,
  });

/** `refetchInterval` lets the return page poll an invoice until it is paid. */
export const useInvoice = (orgId: string, invoiceId: string, refetchInterval?: number | false) =>
  useQuery({
    queryKey: queryKeys.tenant.invoice(orgId, invoiceId),
    queryFn: ({ signal }) => paymentsApi.invoice(orgId, invoiceId, signal),
    enabled: invoiceId !== '',
    ...(refetchInterval !== undefined ? { refetchInterval } : {}),
  });

export const usePayInvoice = (orgId: string) =>
  useTenantMutation(orgId, (v: { invoiceId: string; input: PayInvoiceRequest }) =>
    paymentsApi.payInvoice(orgId, v.invoiceId, v.input),
  );

export const usePayments = (orgId: string, page: number) =>
  useQuery({
    queryKey: queryKeys.tenant.payments(orgId, page),
    queryFn: ({ signal }) => paymentsApi.payments(orgId, page, signal),
    placeholderData: keepPreviousData,
  });

export const usePaymentMethods = (orgId: string) =>
  useQuery({
    queryKey: queryKeys.tenant.paymentMethods(orgId),
    queryFn: ({ signal }) => paymentsApi.paymentMethods(orgId, signal),
  });

export const useSetupPaymentMethod = (orgId: string) =>
  useTenantMutation(orgId, () => paymentsApi.setupPaymentMethod(orgId));
export const useSetDefaultPaymentMethod = (orgId: string) =>
  useTenantMutation(orgId, (id: string) => paymentsApi.setDefaultPaymentMethod(orgId, id));
export const useRemovePaymentMethod = (orgId: string) =>
  useTenantMutation(orgId, (id: string) => paymentsApi.removePaymentMethod(orgId, id));

export const useBillingProfile = (orgId: string) =>
  useQuery({
    queryKey: queryKeys.tenant.billingProfile(orgId),
    queryFn: ({ signal }) => paymentsApi.profile(orgId, signal),
  });
export const useUpdateBillingProfile = (orgId: string) =>
  useTenantMutation(orgId, (input: BillingProfileInput) => paymentsApi.updateProfile(orgId, input));

export const usePublicPlans = () =>
  useQuery({ queryKey: queryKeys.billing.publicPlans(), queryFn: ({ signal }) => api.publicPlans(signal) });

export const useOrgPlans = (orgId: string) =>
  useQuery({ queryKey: queryKeys.tenant.billingPlans(orgId), queryFn: ({ signal }) => api.plans(orgId, signal) });

export const useSubscription = (orgId: string) =>
  useQuery({
    queryKey: queryKeys.tenant.subscription(orgId),
    queryFn: ({ signal }) => api.subscription(orgId, signal),
  });

export const useChangePlan = (orgId: string) =>
  useTenantMutation(orgId, (input: ChangePlanRequest) => api.changePlan(orgId, input));

export const useUsage = (orgId: string) =>
  useQuery({ queryKey: queryKeys.tenant.usage(orgId), queryFn: ({ signal }) => api.usage(orgId, signal) });

export const useUsageRecords = (orgId: string, cursor: string | null) =>
  useQuery({
    queryKey: queryKeys.tenant.usageRecords(orgId, cursor),
    queryFn: ({ signal }) => api.usageRecords(orgId, cursor, signal),
    placeholderData: keepPreviousData,
  });
