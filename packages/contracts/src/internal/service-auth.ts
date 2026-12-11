/**
 * Service-to-service authentication (ADR-0014).
 * Internal endpoints: `${INTERNAL_BASE_PATH}/*` on private ports, `Authorization: Service <JWT>`.
 */

export const SERVICE_NAMES = ['core-api', 'billing-service', 'worker'] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];

/** Default ports (ARCHITECTURE §2). */
export const SERVICE_PORTS = {
  'core-api': { public: 4000, internal: 4100 },
  'billing-service': { public: 4300, internal: 4200 },
  worker: { health: 4400 },
} as const;

export const INTERNAL_SCOPES = {
  AUTHZ_RESOLVE: 'authz:resolve',
  ORGANIZATIONS_READ: 'organizations:read',
  ENTITLEMENTS_READ: 'entitlements:read',
  ACCOUNTS_READ: 'accounts:read',
  ACCOUNTS_WRITE: 'accounts:write',
  USAGE_WRITE: 'usage:write',
} as const;
export type InternalScope = (typeof INTERNAL_SCOPES)[keyof typeof INTERNAL_SCOPES];

/** Which caller may use which scope on which audience. Receivers reject anything else. */
export const INTERNAL_SCOPE_MATRIX: Readonly<
  Record<ServiceName, Partial<Record<ServiceName, readonly InternalScope[]>>>
> = {
  'core-api': {
    'billing-service': ['entitlements:read', 'accounts:read', 'accounts:write', 'usage:write'],
  },
  'billing-service': {
    'core-api': ['authz:resolve', 'organizations:read'],
  },
  worker: {
    'core-api': ['organizations:read'],
    'billing-service': ['entitlements:read', 'accounts:write', 'usage:write'],
  },
};

/** JWT claims of a service token (EdDSA / Ed25519, exp - iat <= 60 s). */
export interface ServiceTokenClaims {
  iss: ServiceName;
  aud: ServiceName;
  iat: number;
  exp: number;
  jti: string;
  scope: InternalScope[];
}

export const SERVICE_TOKEN_MAX_TTL_SECONDS = 60;
export const SERVICE_TOKEN_CLOCK_LEEWAY_SECONDS = 30;

/** Client timeouts in ms (ADR-0014). */
export const INTERNAL_CALL_TIMEOUTS_MS = {
  'core-api->billing-service': 800,
  'billing-service->core-api': 500,
  'worker->core-api': 2000,
  'worker->billing-service': 2000,
} as const;
