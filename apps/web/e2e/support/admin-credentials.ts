/**
 * Seeded platform admin credentials. Nothing is hardcoded: they come from E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD, or
 * from SEED_PLATFORM_ADMIN_EMAIL / SEED_PLATFORM_ADMIN_PASSWORD (environment or the git-ignored
 * apps/core-api/.env.local that `pnpm db:seed` reads for the same purpose). `undefined` = no seeded admin.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

function fromEnvFile(key: string): string | undefined {
  const file = resolve(__dirname, '../../../core-api/.env.local');
  if (!existsSync(file)) return undefined;
  const line = readFileSync(file, 'utf8')
    .split('\n')
    .find((l) => l.startsWith(`${key}=`));
  const value = line
    ?.slice(key.length + 1)
    .trim()
    .replace(/^(['"])(.*)\1$/, '$2');
  return value || undefined;
}

const pick = (...keys: string[]): string | undefined =>
  keys.map((k) => process.env[k]?.trim() || fromEnvFile(k)).find(Boolean);

export function platformAdminCredentials(): { email: string; password: string } | undefined {
  const email = pick('E2E_ADMIN_EMAIL', 'SEED_PLATFORM_ADMIN_EMAIL');
  const password = pick('E2E_ADMIN_PASSWORD', 'SEED_PLATFORM_ADMIN_PASSWORD');
  return email && password ? { email, password } : undefined;
}
