#!/usr/bin/env node
// Runs the Prisma CLI with BILLING_DATABASE_URL replaced by BILLING_MIGRATOR_DATABASE_URL (when set),
// so migrations execute as nexus_migrator_billing (DDL rights on schema "billing" only) — docs/DATABASE.md §9.3.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const migratorUrl = process.env.BILLING_MIGRATOR_DATABASE_URL;
const env = { ...process.env };
if (migratorUrl) env.BILLING_DATABASE_URL = migratorUrl;
else console.warn('[db-billing] BILLING_MIGRATOR_DATABASE_URL not set — running Prisma with BILLING_DATABASE_URL');

const result = spawnSync('prisma', process.argv.slice(2), {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});
process.exit(result.status ?? 1);
