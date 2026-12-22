/**
 * Shared helpers for the load-test scripts (docs/PERFORMANCE.md): config, a tiny cookie-jar HTTP client for the
 * seeding phase, RFC 6238 TOTP (same algorithm as apps/core-api/src/__tests__/support/totp.ts and
 * apps/web/e2e/support/totp.ts) and the signed service token used to read core-api's internal stats.
 */
import { createHmac, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

export const LOAD_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = join(LOAD_DIR, '..');
export const FIXTURE_FILE = join(LOAD_DIR, '.data', 'fixture.json');
// Must not appear in breach corpora: sign-up runs the HIBP check (a well-known passphrase gets PASSWORD_COMPROMISED).
export const PASSWORD = process.env.LOAD_USER_PASSWORD ?? 'nexuscore-load-7f3c9a2e-41b8-4d6e';

const envFile = (app, name) => {
  const file = join(ROOT, 'apps', app, name);
  return existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {};
};
export const coreEnv = () => ({ ...envFile('core-api', '.env'), ...envFile('core-api', '.env.local'), ...process.env });
export const billingEnv = () => ({
  ...envFile('billing-service', '.env'),
  ...envFile('billing-service', '.env.local'),
  ...process.env,
});

export const CORE_URL = process.env.LOAD_CORE_URL ?? 'http://127.0.0.1:4000';
export const CORE_INTERNAL_URL = process.env.LOAD_CORE_INTERNAL_URL ?? 'http://127.0.0.1:4100';
export const BILLING_URL = process.env.LOAD_BILLING_URL ?? 'http://127.0.0.1:4300';
/** Better Auth's trusted origin: cookie-authenticated mutations must carry it (SECURITY-REVIEW-P11 F-2). */
export const ORIGIN = process.env.LOAD_ORIGIN ?? coreEnv().APP_URL ?? 'http://localhost:3000';
export const FAKE_WEBHOOK_SECRET = process.env.FAKE_PROVIDER_WEBHOOK_SECRET ?? 'load-fake-webhook-secret';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const uniq = () => randomUUID().slice(0, 8);

/** Minimal HTTP client with a cookie jar. */
export class Client {
  constructor(base = CORE_URL) {
    this.base = base;
    this.jar = new Map();
  }
  /** Client carrying a `name=value; ...` cookie string saved by the seed. */
  static fromCookie(cookie) {
    const c = new Client();
    for (const part of cookie.split('; '))
      c.jar.set(part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1));
    return c;
  }
  get cookie() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  async request(method, path, body, { base = this.base, headers = {} } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        origin: ORIGIN,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(this.jar.size ? { cookie: this.cookie } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
    });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const i = pair.indexOf('=');
      const value = pair.slice(i + 1);
      if (value === '' || /max-age=0/i.test(line)) this.jar.delete(pair.slice(0, i));
      else this.jar.set(pair.slice(0, i), value);
    }
    const text = await res.text();
    let json;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    return { status: res.status, body: json, text };
  }
  get = (path, opts) => this.request('GET', path, undefined, opts);
  post = (path, body, opts) => this.request('POST', path, body ?? {}, opts);
  async ok(method, path, body, opts) {
    const res = await this.request(method, path, body, opts);
    if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status} ${res.text.slice(0, 300)}`);
    return res.body?.data ?? res.body;
  }
}

// ---- TOTP (RFC 6238, HMAC-SHA1, 6 digits, 30 s) ----------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32decode = (s) => {
  let bits = '';
  for (const ch of s.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
};
export const secretFromUri = (uri) => new URL(uri).searchParams.get('secret');
export function totp(secret, at = Date.now()) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const h = createHmac('sha1', b32decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// ---- service token (billing-service -> core-api internal stats) ------------------------------------------
export async function coreInternalGet(path) {
  const kit = createRequire(join(ROOT, 'packages/service-kit/package.json'))('./dist/index.js');
  const signer = new kit.ServiceTokenSigner('billing-service', kit.parsePrivateKey(billingEnv().SERVICE_PRIVATE_KEY));
  const token = signer.sign({ aud: 'core-api', scope: ['organizations:read'] });
  const res = await fetch(CORE_INTERNAL_URL + path, { headers: { authorization: `Service ${token}` } });
  if (!res.ok) throw new Error(`${path} -> ${res.status}`);
  return (await res.json()).data;
}

export const authzCacheStats = () => coreInternalGet('/internal/v1/stats/authz-cache');

/** Prisma client of the core schema (seeding only: users' email verification, outbox tokens, platform role). */
export function corePrisma() {
  const { PrismaClient } = createRequire(join(ROOT, 'packages/db-core/package.json'))('./dist/index.js');
  return new PrismaClient({ datasources: { db: { url: coreEnv().CORE_DATABASE_URL } } });
}

/**
 * Removes the 2FA the load seed enrolled on the seeded platform admin (password + current TOTP code), leaving the
 * account as `pnpm db:seed` created it. Needs `load/.data/fixture.json`; a no-op when there is nothing to restore.
 */
export async function restoreAdmin(fixture) {
  const admin = fixture?.admin;
  if (!admin?.secret) return false;
  const client = new Client();
  const res = await client.post('/api/auth/sign-in/email', { email: admin.email, password: admin.password });
  if (res.status !== 200) throw new Error(`admin sign-in failed: ${res.status}`);
  if (res.body?.twoFactorRedirect) {
    const v = await client.post('/api/auth/two-factor/verify-totp', { code: totp(admin.secret) });
    if (v.status !== 200) throw new Error(`TOTP verification failed: ${v.status}`);
  } else if (!res.body?.user?.twoFactorEnabled) {
    return false; // already without 2FA
  }
  const off = await client.post('/api/auth/two-factor/disable', { password: admin.password, code: totp(admin.secret) });
  if (off.status !== 200) throw new Error(`could not disable 2FA: ${off.status} ${off.text}`);
  return true;
}

export const readFixture = () => (existsSync(FIXTURE_FILE) ? JSON.parse(readFileSync(FIXTURE_FILE, 'utf8')) : null);
