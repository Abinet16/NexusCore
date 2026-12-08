import type { CompiledPermissionSet, PlatformRole } from '@nexuscore/contracts';
import type { Request } from 'express';

/** Authenticated end user of a billing request (resolved through core-api, AUTHORIZATION §10). */
export interface BillingPrincipal {
  userId: string;
  email: string;
  name: string;
  emailVerified: boolean;
  platformRole: PlatformRole;
  sessionTokenHash: string;
}

/** Tenant context of `/orgs/:orgId/billing/**` routes — built only from core's answer for the path org. */
export interface BillingTenant {
  organizationId: string;
  membershipId: string;
  userId: string;
  authzVersion: number;
  organizationStatus: 'active' | 'suspended';
  roleKeys: string[];
  isOwner: boolean;
  permissions: CompiledPermissionSet;
}

export type BillingRequest = Request & { principal?: BillingPrincipal; tenant?: BillingTenant };
