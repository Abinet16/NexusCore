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
} from '@nexuscore/contracts';
import { useQuery } from '@tanstack/react-query';

import { type ApiClient, apiClient } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';

import { useTenantMutation } from '../workspace/use-tenant-mutation';

const billing = (orgId: string) => `/orgs/${encodeURIComponent(orgId)}/billing`;

export const billingApi = (client: ApiClient = apiClient) => ({
  publicPlans: (signal?: AbortSignal) => client.get<PublicPlan[]>('/public/plans', signal ? { signal } : {}),
  plans: (orgId: string, signal?: AbortSignal) =>
    client.get<PlanWithPrices[]>(`${billing(orgId)}/plans`, signal ? { signal } : {}),
  subscription: (orgId: string, signal?: AbortSignal) =>
    client.get<SubscriptionView | null>(`${billing(orgId)}/subscription`, signal ? { signal } : {}),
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
  useQuery({ queryKey: queryKeys.tenant.subscription(orgId), queryFn: ({ signal }) => api.subscription(orgId, signal) });

export const useChangePlan = (orgId: string) =>
  useTenantMutation(orgId, (input: ChangePlanRequest) => api.changePlan(orgId, input));
