import { join } from 'node:path';

import type { NextConfig } from 'next';

import { edgeRewrites, edgeTargetsFromEnv } from './src/lib/edge-routes';
import { securityHeaders } from './src/lib/security-headers';

/**
 * Same-origin API proxy (ARCHITECTURE §6.1): rewrites are resolved at BUILD time from
 * CORE_API_URL / BILLING_API_URL (baked into the routes manifest). The Docker image therefore takes them
 * as build args (infra/docker/web.Dockerfile); changing them requires a rebuild.
 * `/internal/**` is never routed; webhooks go through the ingress only.
 *
 * NEXT_OUTPUT=standalone (set by the Dockerfile) emits a self-contained server (`.next/standalone`)
 * traced from the monorepo root; local `next dev` / `next start` keep the default output.
 */
const standalone = process.env.NEXT_OUTPUT === 'standalone';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@nexuscore/ui', '@nexuscore/module-project-management', '@nexuscore/module-reporting-analytics'],
  ...(standalone ? { output: 'standalone', outputFileTracingRoot: join(__dirname, '../..') } : {}),
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders(process.env.NODE_ENV === 'production') }];
  },
  async rewrites() {
    return { beforeFiles: edgeRewrites(edgeTargetsFromEnv()), afterFiles: [], fallback: [] };
  },
};

export default nextConfig;
