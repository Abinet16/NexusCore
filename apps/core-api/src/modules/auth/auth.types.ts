import type { PlatformRole as ApiPlatformRole, TenantContext } from '@nexuscore/contracts';
import type { PlatformRole } from '@nexuscore/db-core';
import type { Request } from 'express';

/** The authenticated end user of a request (set by SessionGuard, AUTHORIZATION §1.3). */
export interface AuthPrincipal {
  userId: string;
  email: string;
  name: string;
  emailVerified: boolean;
  platformRole: PlatformRole;
  sessionId: string;
  /** SHA-256 of the raw session token (cross-service session id, AUTHORIZATION §10). */
  sessionTokenHash: string;
}

/** Organization context of a tenant request (set by TenantContextGuard, MULTI-TENANCY §3). */
export interface RequestTenant extends TenantContext {
  organizationStatus: 'ACTIVE' | 'SUSPENDED';
}

export type AppRequest = Request & { principal?: AuthPrincipal; tenant?: RequestTenant };

const API_PLATFORM_ROLES: Readonly<Record<PlatformRole, ApiPlatformRole>> = {
  USER: 'user',
  PLATFORM_SUPPORT: 'platform_support',
  PLATFORM_ADMIN: 'platform_admin',
};

/** DB enum → API value (API-CONTRACTS §1: lower-case snake enums). */
export const toApiPlatformRole = (role: PlatformRole): ApiPlatformRole => API_PLATFORM_ROLES[role];
