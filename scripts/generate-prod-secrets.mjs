#!/usr/bin/env node
/**
 * P12-1 — generate the production Compose secret files (infra/compose/docker-compose.prod.yml, docs/DEPLOYMENT.md §3).
 *
 *   node scripts/generate-prod-secrets.mjs [--dir <path>] [--force]
 *
 * Writes into <dir> (default infra/compose/secrets, git-ignored via `secrets/`; dir 0700, files 0600):
 *   postgres_superuser_password, db_migrator_core_password, db_migrator_billing_password, db_core_password,
 *   db_billing_password, redis_password            raw single-line secrets
 *   core-api.env, billing-service.env, worker.env  dotenv files mounted at /app/.env.local (service Ed25519 keys,
 *                                                  DB URLs, REDIS_URL, BETTER_AUTH_SECRET, provider secrets)
 *   migrate-core.env, migrate-billing.env          dotenv files sourced by the migration jobs
 * Refuses to overwrite existing files without --force (rotating everything at once is rarely what you want:
 * see the rotation procedures in docs/DEPLOYMENT.md). Payment-provider keys and SMTP_URL are NOT generated: fill the
 * commented placeholders (or set SMTP_URL in the environment when running this script).
 *
 * Needs packages/contracts built (`pnpm --filter @nexuscore/contracts build`) for the service names and scope matrix.
 */
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const force = args.includes('--force');
const dirArg = args.indexOf('--dir');
const dir = resolve(dirArg >= 0 ? args[dirArg + 1] : join(root, 'infra/compose/secrets'));

const contractsDist = join(root, 'packages/contracts/dist/index.js');
if (!existsSync(contractsDist)) {
  console.error('packages/contracts is not built — run `pnpm --filter @nexuscore/contracts build` first.');
  process.exit(1);
}
const { SERVICE_NAMES, INTERNAL_SCOPE_MATRIX } = await import(contractsDist);

mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);

const hex = (bytes = 32) => randomBytes(bytes).toString('hex'); // URL-safe: usable inside DB/Redis URLs
const files = new Map();

const passwords = {
  postgres_superuser_password: hex(),
  db_migrator_core_password: hex(),
  db_migrator_billing_password: hex(),
  db_core_password: hex(),
  db_billing_password: hex(),
  redis_password: hex(),
};
for (const [name, value] of Object.entries(passwords)) files.set(name, `${value}\n`);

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
const callersOf = (target) => SERVICE_NAMES.filter((caller) => INTERNAL_SCOPE_MATRIX[caller]?.[target] !== undefined);
const keyLines = (service) => {
  const trusted = Object.fromEntries(
    callersOf(service).map((caller) => [caller, { [keys[caller].kid]: keys[caller].publicPem }]),
  );
  return [
    `# service key ${keys[service].kid}; trusted callers: ${Object.keys(trusted).join(', ') || 'none'}`,
    `SERVICE_PRIVATE_KEY="${keys[service].privatePem.trim().replace(/\n/g, '\\n')}"`,
    `SERVICE_TRUSTED_KEYS='${JSON.stringify(trusted)}'`,
  ];
};

const db = {
  core: `postgresql://nexus_core:${passwords.db_core_password}@postgres:5432/nexuscore?schema=core`,
  billing: `postgresql://nexus_billing:${passwords.db_billing_password}@postgres:5432/nexuscore?schema=billing`,
  migratorCore: `postgresql://nexus_migrator_core:${passwords.db_migrator_core_password}@postgres:5432/nexuscore?schema=core`,
  migratorBilling: `postgresql://nexus_migrator_billing:${passwords.db_migrator_billing_password}@postgres:5432/nexuscore?schema=billing`,
};
const redisUrl = `REDIS_URL=redis://:${passwords.redis_password}@redis:6379`;
const providers = [
  '# Payment providers: set the ones you use (a provider is registered only when its key AND webhook secret are set).',
  '# STRIPE_SECRET_KEY=sk_live_...',
  '# STRIPE_WEBHOOK_SECRET=whsec_...',
  '# CHAPA_SECRET_KEY=CHASECK-...',
  '# CHAPA_WEBHOOK_SECRET=...',
  '# ARIFPAY_API_KEY=...',
  '# ARIFPAY_WEBHOOK_SECRET=...   # >= 32 random chars: `openssl rand -hex 32`',
  '# ARIFPAY_BENEFICIARY_ACCOUNT=',
  '# ARIFPAY_BENEFICIARY_BANK=',
  '# NEVER set FAKE_PAYMENT_PROVIDER_ENABLED / FAKE_PROVIDER_WEBHOOK_SECRET in production (the services refuse to boot).',
];
const smtp = process.env.SMTP_URL
  ? `SMTP_URL=${process.env.SMTP_URL}`
  : 'SMTP_URL=smtp://CHANGE-ME-smtp-host.invalid:587  # REQUIRED: smtps://user:pass@host:465 or smtp://user:pass@host:587';

files.set(
  'core-api.env',
  [
    '# core-api secrets (mounted at /app/.env.local)',
    ...keyLines('core-api'),
    `CORE_DATABASE_URL=${db.core}`,
    redisUrl,
    `BETTER_AUTH_SECRET="${randomBytes(32).toString('base64')}"  # see docs/DEPLOYMENT.md before ever changing this (2FA secrets are encrypted with it)`,
    '# S3_ACCESS_KEY_ID= / S3_SECRET_ACCESS_KEY=   (not used yet: object storage is a stub)',
    '',
  ].join('\n'),
);
files.set(
  'billing-service.env',
  [
    '# billing-service secrets (mounted at /app/.env.local)',
    ...keyLines('billing-service'),
    `BILLING_DATABASE_URL=${db.billing}`,
    redisUrl,
    ...providers,
    '',
  ].join('\n'),
);
files.set(
  'worker.env',
  [
    '# worker secrets (mounted at /app/.env.local); provider values must equal billing-service',
    ...keyLines('worker'),
    `CORE_DATABASE_URL=${db.core}`,
    `BILLING_DATABASE_URL=${db.billing}`,
    redisUrl,
    smtp,
    ...providers,
    '',
  ].join('\n'),
);
files.set(
  'migrate-core.env',
  `# sourced by the migrate-core job (sh)\nCORE_MIGRATOR_DATABASE_URL='${db.migratorCore}'\nCORE_DATABASE_URL='${db.core}'\n`,
);
files.set(
  'migrate-billing.env',
  `# sourced by the migrate-billing job (sh)\nBILLING_MIGRATOR_DATABASE_URL='${db.migratorBilling}'\nBILLING_DATABASE_URL='${db.billing}'\n`,
);

const clashes = [...files.keys()].filter((name) => existsSync(join(dir, name)));
if (clashes.length && !force) {
  console.error(`Refusing to overwrite existing files in ${dir}: ${clashes.join(', ')} (use --force).`);
  process.exit(1);
}
for (const [name, content] of files) {
  const path = join(dir, name);
  writeFileSync(path, content, { mode: 0o600 });
  chmodSync(path, 0o600);
  console.log(`wrote ${path}`);
}
console.log('\nNext: fill SMTP_URL (worker.env) and the payment-provider keys (billing-service.env + worker.env).');
