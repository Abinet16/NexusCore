#!/usr/bin/env node
/**
 * P2-13 — generate DEV Ed25519 service keys (ADR-0014) into each service's git-ignored `.env.local`.
 *
 *   pnpm keys:generate            # create keys if none exist yet
 *   pnpm keys:generate --force    # rotate: new keys for every service (restart all services)
 *
 * For every service S in SERVICE_NAMES it writes `apps/S/.env.local` with
 *   SERVICE_PRIVATE_KEY   S's PKCS#8 PEM (escaped newlines, double-quoted)
 *   SERVICE_TRUSTED_KEYS  { caller: { kid: SPKI PEM } } for each caller permitted to call S by
 *                         INTERNAL_SCOPE_MATRIX (core-api ← billing-service, worker; billing-service ← core-api, worker)
 * inside a managed block; other lines in `.env.local` are preserved. `kid` = first 16 chars of
 * base64url(SHA-256(SPKI DER)) — identical to service-kit `keyIdFor`, which the services use by default.
 *
 * It also makes sure `apps/core-api/.env.local` holds a random `BETTER_AUTH_SECRET` (32 bytes, base64) in
 * its own managed block — created only when no `BETTER_AUTH_SECRET=` line exists yet (never rotated
 * implicitly: rotating it invalidates every session).
 *
 * Dev/test only. Production keys come from the secret manager, never from this script; `.env.local`
 * is git-ignored (`.env.*`) and written with mode 0600.
 */
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const force = process.argv.includes('--force');

const contractsDist = join(root, 'packages/contracts/dist/index.js');
if (!existsSync(contractsDist)) {
  console.error('packages/contracts is not built — run `pnpm --filter @nexuscore/contracts build` first.');
  process.exit(1);
}
const { SERVICE_NAMES, INTERNAL_SCOPE_MATRIX } = await import(contractsDist);

const BEGIN = '# >>> nexuscore service keys (scripts/generate-service-keys.mjs) — DEV ONLY, NEVER COMMIT';
const END = '# <<< nexuscore service keys';

const envLocalPath = (service) => join(root, 'apps', service, '.env.local');
const hasManagedBlock = (service) =>
  existsSync(envLocalPath(service)) && readFileSync(envLocalPath(service), 'utf8').includes(BEGIN);

/** Appends a dev BETTER_AUTH_SECRET to core-api's .env.local unless one is already defined there. */
function ensureAuthSecret() {
  const path = envLocalPath('core-api');
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  if (/^BETTER_AUTH_SECRET=\S+/m.test(current)) return;
  const block = [
    '# >>> nexuscore auth secret (scripts/generate-service-keys.mjs) — DEV ONLY, NEVER COMMIT',
    `BETTER_AUTH_SECRET=${randomBytes(32).toString('base64')}`,
    '# <<< nexuscore auth secret',
  ].join('\n');
  writeFileSync(path, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${block}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  console.log(`wrote BETTER_AUTH_SECRET to ${relative(root, path)}`);
}

const existing = SERVICE_NAMES.filter(hasManagedBlock);
if (existing.length && !force) {
  console.log(`Service keys already exist for: ${existing.join(', ')}. Use --force to rotate all keys.`);
  ensureAuthSecret();
  process.exit(0);
}

const keys = Object.fromEntries(
  SERVICE_NAMES.map((service) => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const der = publicKey.export({ type: 'spki', format: 'der' });
    return [
      service,
      {
        kid: createHash('sha256').update(der).digest('base64url').slice(0, 16),
        privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
        publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      },
    ];
  }),
);

/** Callers allowed to call `target` (they need a trusted key entry there). */
const callersOf = (target) => SERVICE_NAMES.filter((caller) => INTERNAL_SCOPE_MATRIX[caller]?.[target] !== undefined);

for (const service of SERVICE_NAMES) {
  const trusted = Object.fromEntries(
    callersOf(service).map((caller) => [caller, { [keys[caller].kid]: keys[caller].publicPem }]),
  );
  const block = [
    BEGIN,
    `# generated ${new Date().toISOString()} — kid ${keys[service].kid}; trusted callers: ${Object.keys(trusted).join(', ') || 'none'}`,
    `SERVICE_PRIVATE_KEY="${keys[service].privatePem.trim().replace(/\n/g, '\\n')}"`,
    `SERVICE_TRUSTED_KEYS='${JSON.stringify(trusted)}'`,
    END,
  ].join('\n');

  const path = envLocalPath(service);
  const current = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const start = current.indexOf(BEGIN);
  const end = current.indexOf(END);
  const next =
    start >= 0 && end > start
      ? `${current.slice(0, start)}${block}${current.slice(end + END.length)}`
      : `${current}${current && !current.endsWith('\n') ? '\n' : ''}${block}\n`;
  writeFileSync(path, next, { mode: 0o600 });
  chmodSync(path, 0o600);
  console.log(
    `wrote ${relative(root, path)} (kid ${keys[service].kid}; trusts ${Object.keys(trusted).join(', ') || 'none'})`,
  );
}
ensureAuthSecret();
console.log('Restart running services to pick up the new keys.');
