/**
 * Breached-password check (P11-4, SECURITY §3.1) against the Have I Been Pwned "Pwned Passwords" range API
 * using k-anonymity: only the first 5 hex characters of the password's SHA-1 leave the process, the response
 * (every hash suffix with that prefix, padded with fake entries via `Add-Padding: true`) is matched locally.
 *
 * Better Auth's own `haveIBeenPwned` plugin was evaluated and not used: it has no timeout, fails CLOSED
 * (500) when the API is down, cannot be switched off per environment and emits no signal when unavailable.
 * This implementation fails OPEN: an unreachable/slow API must not block registration or recovery; the
 * condition is logged with a stable `metric` field (log-based counter / alert).
 */
import { createHash } from 'node:crypto';

import type { Logger } from '@nexuscore/observability';

export const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
export const BREACHED_PASSWORD_UNAVAILABLE_METRIC = 'auth_breached_password_check_unavailable';

export interface BreachedPasswordChecker {
  /** True when the password appears in known breaches. Never throws; `false` when the check is unavailable. */
  isBreached(password: string): Promise<boolean>;
}

export interface BreachedPasswordCheckerOptions {
  enabled: boolean;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  logger: Logger;
  baseUrl?: string;
}

/** True when `body` (HIBP range response) lists `suffix` with a count > 0 (padding entries have count 0). */
export function rangeContains(body: string, suffix: string): boolean {
  const wanted = `${suffix.toUpperCase()}:`;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length <= wanted.length || trimmed.slice(0, wanted.length).toUpperCase() !== wanted) continue;
    const count = Number(trimmed.slice(wanted.length));
    return Number.isFinite(count) && count > 0;
  }
  return false;
}

export function createBreachedPasswordChecker(options: BreachedPasswordCheckerOptions): BreachedPasswordChecker {
  const { enabled, timeoutMs, fetchImpl, logger, baseUrl = HIBP_RANGE_URL } = options;
  return {
    async isBreached(password) {
      if (!enabled) return false;
      const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
      const prefix = sha1.slice(0, 5);
      try {
        const res = await fetchImpl(`${baseUrl}${prefix}`, {
          headers: { 'Add-Padding': 'true', 'User-Agent': 'NexusCore-core-api' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`range API answered ${res.status}`);
        return rangeContains(await res.text(), sha1.slice(5));
      } catch (error) {
        logger.warn(
          { metric: BREACHED_PASSWORD_UNAVAILABLE_METRIC, err: error instanceof Error ? error.message : String(error) },
          'breached-password check unavailable; allowing the password (fail-open)',
        );
        return false;
      }
    },
  };
}
