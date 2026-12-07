#!/usr/bin/env node
// Runs the Prisma CLI with CORE_DATABASE_URL replaced by CORE_MIGRATOR_DATABASE_URL (when set),
// so migrations execute as nexus_migrator_core (DDL rights on schema "core" only) — docs/DATABASE.md §9.3.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (existsSync('.env')) process.loadEnvFile('.env');

const migratorUrl = process.env.CORE_MIGRATOR_DATABASE_URL;
const env = { ...process.env };
if (migratorUrl) env.CORE_DATABASE_URL = migratorUrl;
else console.warn('[db-core] CORE_MIGRATOR_DATABASE_URL not set — running Prisma with CORE_DATABASE_URL');

const result = spawnSync('prisma', process.argv.slice(2), {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
});
process.exit(result.status ?? 1);
