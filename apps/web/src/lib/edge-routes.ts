/**
 * Edge routing of same-origin API paths (docs/ARCHITECTURE.md §6.1), used by next.config.ts rewrites.
 * The same rules are mirrored by the ingress for direct API access.
 *
 *   /api/v1/orgs/:orgId/billing/**   → billing-service
 *   /api/v1/public/plans/**          → billing-service
 *   /api/v1/admin/billing/**         → billing-service
 *   /api/auth/**, other /api/v1/**   → core-api
 *   /api/v1/webhooks/**              → NOT proxied by Next.js (ingress → billing-service directly)
 *   /internal/**                     → NEVER routed (internal listeners only)
 *   /api/health/{core,billing}/{live,ready} → the service's /health/* (web status page; public probes)
 *
 * Rewrites are evaluated by Next.js in order — first match wins. Targets are resolved at build time.
 */

export type EdgeService = 'core-api' | 'billing-service';

export interface EdgeTargets {
  coreApiUrl: string;
  billingApiUrl: string;
}

export interface EdgeRoute {
  service: EdgeService;
  /** Next.js (path-to-regexp) source pattern. */
  source: string;
  /** Path on the target service (same parameters as `source`). */
  path: string;
}

/** Ordered route table (specific billing prefixes before the core catch-all). */
export const EDGE_ROUTES: readonly EdgeRoute[] = [
  { service: 'core-api', source: '/api/health/core/:probe(live|ready)', path: '/health/:probe' },
  { service: 'billing-service', source: '/api/health/billing/:probe(live|ready)', path: '/health/:probe' },
  { service: 'billing-service', source: '/api/v1/orgs/:orgId/billing', path: '/api/v1/orgs/:orgId/billing' },
  {
    service: 'billing-service',
    source: '/api/v1/orgs/:orgId/billing/:path*',
    path: '/api/v1/orgs/:orgId/billing/:path*',
  },
  { service: 'billing-service', source: '/api/v1/public/plans/:path*', path: '/api/v1/public/plans/:path*' },
  { service: 'billing-service', source: '/api/v1/admin/billing/:path*', path: '/api/v1/admin/billing/:path*' },
  { service: 'core-api', source: '/api/auth/:path*', path: '/api/auth/:path*' },
  // everything else under /api/v1 except /api/v1/webhooks (ingress-only)
  { service: 'core-api', source: '/api/v1/:path((?!webhooks(?:/|$)).*)', path: '/api/v1/:path' },
];

const trimSlash = (url: string) => url.replace(/\/+$/, '');

export function edgeRewrites(targets: EdgeTargets): { source: string; destination: string }[] {
  const base: Record<EdgeService, string> = {
    'core-api': trimSlash(targets.coreApiUrl),
    'billing-service': trimSlash(targets.billingApiUrl),
  };
  return EDGE_ROUTES.map((route) => ({ source: route.source, destination: `${base[route.service]}${route.path}` }));
}

/** Rewrite targets from the environment (server/build time only). */
export function edgeTargetsFromEnv(env: NodeJS.ProcessEnv = process.env): EdgeTargets {
  return {
    coreApiUrl: env.CORE_API_URL || 'http://127.0.0.1:4000',
    billingApiUrl: env.BILLING_API_URL || 'http://127.0.0.1:4300',
  };
}
