/**
 * Platform staff must have 2FA (P11-4) — there is no bypass. The seeded admin is therefore enrolled through the
 * real Better Auth endpoints by the spec itself and un-enrolled again afterwards, leaving the seeded account
 * as it was (password only), so repeated runs need no stored secret.
 *
 * If a previous run crashed before cleanup the admin keeps its 2FA: set `E2E_ADMIN_TOTP_SECRET` (the base32 key
 * printed by that run's failure message / your authenticator) and the helper signs in with it and disables 2FA.
 */
import type { Page } from '@playwright/test';

import { secretFromUri, totp } from './totp';

const json = (data: unknown) => ({ data, headers: { 'content-type': 'application/json' } });

export interface AdminSession {
  /** Current base32 TOTP secret of the (now enrolled) admin. */
  secret: string;
  /** Removes 2FA again (password + current code) so the seeded admin is left unchanged. */
  restore(): Promise<void>;
}

/** Trusted origin Better Auth's CSRF check expects on cookie-carrying API calls (same value as the config's baseURL). */
async function origin(page: Page): Promise<string> {
  void page;
  return `http://localhost:${process.env.E2E_WEB_PORT ?? 3100}`;
}

/** Signs in with the password only (API); returns whether a second factor is demanded. */
export async function passwordSignIn(page: Page, email: string, password: string): Promise<{ twoFactor: boolean }> {
  const res = await page.request.post('/api/auth/sign-in/email', {
    ...json({ email, password }),
    headers: { 'content-type': 'application/json', origin: await origin(page) },
  });
  if (!res.ok()) throw new Error(`admin sign-in failed: ${res.status()} ${await res.text()}`);
  return { twoFactor: ((await res.json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect === true };
}

export async function enrollAdminTotp(page: Page, password: string): Promise<AdminSession> {
  const headers = { 'content-type': 'application/json', origin: await origin(page) };
  const enable = await page.request.post('/api/auth/two-factor/enable', { data: { password }, headers });
  if (!enable.ok()) throw new Error(`2FA enable failed: ${enable.status()} ${await enable.text()}`);
  const secret = secretFromUri(((await enable.json()) as { totpURI: string }).totpURI);
  const verify = await page.request.post('/api/auth/two-factor/verify-totp', { data: { code: totp(secret) }, headers });
  if (!verify.ok()) throw new Error(`2FA verify failed (secret ${secret}): ${verify.status()}`);
  return {
    secret,
    restore: async () => {
      const off = await page.request.post('/api/auth/two-factor/disable', {
        data: { password, code: totp(secret) },
        headers,
      });
      if (!off.ok()) throw new Error(`could not disable the admin's 2FA again (secret ${secret}): ${off.status()}`);
    },
  };
}

/** Completes a pending sign-in challenge of an already enrolled admin with `E2E_ADMIN_TOTP_SECRET`, then un-enrolls. */
export async function recoverEnrolledAdmin(page: Page, password: string, knownSecret?: string): Promise<void> {
  const secret = knownSecret ?? process.env.E2E_ADMIN_TOTP_SECRET?.trim();
  if (!secret)
    throw new Error(
      'The seeded admin already has 2FA (a previous run did not clean up). Set E2E_ADMIN_TOTP_SECRET to its base32 key, or disable 2FA in the account settings.',
    );
  const headers = { 'content-type': 'application/json', origin: await origin(page) };
  const verify = await page.request.post('/api/auth/two-factor/verify-totp', { data: { code: totp(secret) }, headers });
  if (!verify.ok()) throw new Error(`E2E_ADMIN_TOTP_SECRET was rejected: ${verify.status()}`);
  const off = await page.request.post('/api/auth/two-factor/disable', {
    data: { password, code: totp(secret) },
    headers,
  });
  if (!off.ok()) throw new Error(`could not disable the admin's 2FA: ${off.status()}`);
}
