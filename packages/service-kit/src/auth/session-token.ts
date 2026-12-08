/**
 * Better Auth session identification shared by core-api (writes `sess:revoked:{hash}` markers) and
 * billing-service (reads them, AUTHORIZATION §10). The session cookie value is `<token>.<signature>`
 * (HMAC with BETTER_AUTH_SECRET, which only core-api holds); a session is identified across services by
 * the SHA-256 of `<token>`, so the raw token is never stored in shared Redis keys.
 */
import { createHash } from 'node:crypto';

import { SESSION_COOKIE_NAMES } from '@nexuscore/contracts';

/** Lower-case hex SHA-256 of the raw session token. */
export const hashSessionToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** Parses a `Cookie` header into name → raw value (first occurrence wins, values URL-decoded). */
export function parseCookieHeader(header: string | undefined | null): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || cookies.has(name)) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      cookies.set(name, value);
    }
  }
  return cookies;
}

/**
 * Extracts the raw session token (without the signature) from a `Cookie` header, or null.
 * Does NOT verify the signature — callers must still validate the session with core-api.
 */
export function sessionTokenFromCookieHeader(header: string | undefined | null): string | null {
  const cookies = parseCookieHeader(header);
  for (const name of SESSION_COOKIE_NAMES) {
    const value = cookies.get(name);
    if (!value) continue;
    const dot = value.lastIndexOf('.');
    const token = dot > 0 ? value.slice(0, dot) : value;
    if (token) return token;
  }
  return null;
}
