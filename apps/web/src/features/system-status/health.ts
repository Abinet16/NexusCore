/**
 * Service readiness via the same-origin proxy (`/api/health/{core,billing}/ready` → service
 * `/health/ready`, docs/API-CONTRACTS.md §6.1). Health bodies are not enveloped and a 503 still carries
 * the report, so this does not go through the enveloped api-client methods.
 */
import { ApiError } from '@/lib/api-client';

export type HealthTarget = 'core' | 'billing';

export interface ReadinessReport {
  status: 'ok' | 'degraded' | 'down';
  checks: Record<string, { status: 'up' | 'down'; latencyMs?: number; error?: string }>;
}

export const HEALTH_TARGETS: readonly { target: HealthTarget; label: string }[] = [
  { target: 'core', label: 'core-api' },
  { target: 'billing', label: 'billing-service' },
];

export const healthPath = (target: HealthTarget) => `/api/health/${target}/ready`;

export async function fetchReadiness(
  target: HealthTarget,
  options: { fetch?: typeof fetch; baseUrl?: string; signal?: AbortSignal } = {},
): Promise<ReadinessReport> {
  const doFetch = options.fetch ?? fetch;
  let res: Response;
  try {
    res = await doFetch(`${options.baseUrl ?? ''}${healthPath(target)}`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'The web server could not be reached.');
  }
  const body = (await res.json().catch(() => null)) as Partial<ReadinessReport> | null;
  if (body && typeof body.status === 'string' && body.checks && typeof body.checks === 'object') {
    return body as ReadinessReport;
  }
  // proxy could not reach the service (Next.js answers 500/502/504 without a report)
  throw new ApiError(res.status, 'DEPENDENCY_UNAVAILABLE', `Service unreachable (HTTP ${res.status}).`);
}
