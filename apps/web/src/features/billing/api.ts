/**
 * Plans and subscription (API-CONTRACTS §6.9, billing-service). Phase 5: change-plan needs no payment.
 * Mutations go through {@link useTenantMutation}; billing paths are routed to billing-service by the edge.
 */
import type {
  ChangePlanRequest,
  ChangePlanResponse,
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

const api = billingApi();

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
