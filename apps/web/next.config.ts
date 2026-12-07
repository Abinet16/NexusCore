import type { NextConfig } from 'next';

import { edgeRewrites, edgeTargetsFromEnv } from './src/lib/edge-routes';

/**
 * Same-origin API proxy (ARCHITECTURE §6.1): rewrites are resolved at build/start time from
 * CORE_API_URL / BILLING_API_URL. `/internal/**` is never routed; webhooks go through the ingress only.
 */
const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@nexuscore/ui'],
  async rewrites() {
    return { beforeFiles: edgeRewrites(edgeTargetsFromEnv()), afterFiles: [], fallback: [] };
  },
};

export default nextConfig;
