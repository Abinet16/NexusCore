import { EDGE_ROUTES, edgeRewrites, type EdgeService } from '../edge-routes';

// The matcher Next.js itself uses for rewrite sources.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { pathToRegexp } = require('next/dist/compiled/path-to-regexp') as {
  pathToRegexp: (path: string, keys?: unknown[], options?: { strict?: boolean }) => RegExp;
};

const compiled = EDGE_ROUTES.map((route) => ({ ...route, re: pathToRegexp(route.source, [], { strict: true }) }));

/** First matching route wins (Next.js rewrite semantics). */
const routeOf = (pathname: string): EdgeService | null => compiled.find((r) => r.re.test(pathname))?.service ?? null;

describe('edge routes (ARCHITECTURE §6.1)', () => {
  it.each([
    ['/api/v1/orgs/0190c0de-0000-7000-8000-000000000001/billing', 'billing-service'],
    ['/api/v1/orgs/0190c0de-0000-7000-8000-000000000001/billing/subscription/checkout', 'billing-service'],
    ['/api/v1/public/plans', 'billing-service'],
    ['/api/v1/public/plans/pro', 'billing-service'],
    ['/api/v1/admin/billing', 'billing-service'],
    ['/api/v1/admin/billing/plans', 'billing-service'],
    ['/api/health/billing/ready', 'billing-service'],
    ['/api/auth/sign-in/email', 'core-api'],
    ['/api/v1/me', 'core-api'],
    ['/api/v1/orgs/0190c0de-0000-7000-8000-000000000001/members', 'core-api'],
    ['/api/v1/orgs/x/billing-contacts', 'core-api'],
    ['/api/v1/admin/organizations', 'core-api'],
    ['/api/v1/webhooks-history', 'core-api'],
    ['/api/health/core/live', 'core-api'],
  ] as const)('%s → %s', (path, service) => {
    expect(routeOf(path)).toBe(service);
  });

  it.each([
    '/api/v1/webhooks/stripe', // ingress → billing-service directly, never via Next.js
    '/api/v1/webhooks',
    '/internal/v1/ping',
    '/internal/v1/authz/resolve',
    '/api/health/core/metrics',
    '/health/ready',
  ])('%s is not proxied', (path) => {
    expect(routeOf(path)).toBeNull();
  });

  it('builds destinations on the configured targets and never targets /internal', () => {
    const rewrites = edgeRewrites({ coreApiUrl: 'http://core:4000/', billingApiUrl: 'http://billing:4300' });
    expect(rewrites).toContainEqual({ source: '/api/auth/:path*', destination: 'http://core:4000/api/auth/:path*' });
    expect(rewrites).toContainEqual({
      source: '/api/v1/public/plans/:path*',
      destination: 'http://billing:4300/api/v1/public/plans/:path*',
    });
    expect(rewrites).toContainEqual({
      source: '/api/health/billing/:probe(live|ready)',
      destination: 'http://billing:4300/health/:probe',
    });
    for (const r of rewrites) expect(r.destination).not.toMatch(/\/internal(\/|$)/);
  });
});
