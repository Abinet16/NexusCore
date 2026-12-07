/**
 * billing-service internal API (consumed by core-api and worker). Base: /internal/v1 on :4200.
 */
import type { EntitlementSnapshot } from '../billing/features.js';
import type { SubscriptionStatus } from '../billing/subscription.js';

/** GET /internal/v1/entitlements/:orgId — scope entitlements:read
 *  Unknown organizations (provisioning not finished) receive the fallback plan snapshot. */
export interface EntitlementSnapshotResponse {
  snapshot: EntitlementSnapshot;
  subscription: {
    id: string;
    status: SubscriptionStatus;
    planKey: string;
    currentPeriodEnd: string;
    trialEndsAt: string | null;
    cancelAtPeriodEnd: boolean;
  } | null;
  accountProvisioned: boolean;
}

/** GET /internal/v1/accounts/:orgId/deletion-eligibility — scope accounts:read */
export interface DeletionEligibilityResponse {
  organizationId: string;
  eligible: boolean;
  reasons: ('open_invoices' | 'live_paid_subscription' | 'pending_payments')[];
}

/** POST /internal/v1/accounts/:orgId/ensure — scope accounts:write (idempotent saga repair) */
export interface EnsureBillingAccountRequest {
  organizationName: string;
}
export interface EnsureBillingAccountResponse {
  organizationId: string;
  created: boolean;
  entitlementsVersion: number;
}
