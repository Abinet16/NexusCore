/**
 * Playwright E2E for the web app against the REAL backend (docs/DEVELOPMENT-ROADMAP.md milestone M1).
 *
 * Prerequisites: Compose infra up, migrated and seeded (`pnpm infra:up`, `pnpm db:migrate:core`,
 * `pnpm db:migrate:billing`, `pnpm db:seed`), service keys generated (`pnpm keys:generate`) and the apps
 * built (`pnpm test:e2e:web` builds them first). Playwright starts core-api, billing-service, worker
 * (their `dist/`) and `next start` itself and stops them afterwards.
 *
 * Ports: web on E2E_WEB_PORT (default 3100; 3000 is often taken locally). core-api / billing-service keep
 * 4000 / 4300 because Next.js bakes the rewrite targets (CORE_API_URL / BILLING_API_URL) at build time.
 * core-api / billing-service get APP_URL = the E2E web origin (Better Auth trusted origin + email links).
 * E2E_REUSE_SERVERS=1 reuses already running servers (they must use the same APP_URL).
 * Better Auth rate limiting is off for the E2E core-api (E2E_AUTH_RATE_LIMIT=true re-enables it).
 */
import { resolve } from 'node:path';

import { defineConfig, devices } from '@playwright/test';

const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
const BASE_URL = `http://localhost:${WEB_PORT}`;
const CI = Boolean(process.env.CI);
const reuseExistingServer = process.env.E2E_REUSE_SERVERS === '1';
const apps = resolve(__dirname, '..');

const serviceEnv = {
  APP_URL: BASE_URL,
  LOG_LEVEL: process.env.E2E_LOG_LEVEL ?? 'warn',
  OTEL_EXPORTER_OTLP_ENDPOINT: '',
};

// The e2e billing flow runs against the opt-in FakePaymentProvider (SECURITY-REVIEW-P11 R-5): billing-service and the worker
// must both enable it, with the same webhook secret (also used by e2e/p9-billing-checkout.spec.ts to sign webhooks).
const fakeProviderEnv = {
  FAKE_PAYMENT_PROVIDER_ENABLED: 'true',
  FAKE_PROVIDER_WEBHOOK_SECRET: process.env.E2E_FAKE_PROVIDER_WEBHOOK_SECRET ?? 'e2e-fake-webhook-secret',
};

export default defineConfig({
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: CI ? [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]] : [['list']],
  outputDir: 'test-results',
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      name: 'core-api',
      command: 'node dist/main.js',
      cwd: resolve(apps, 'core-api'),
      url: 'http://127.0.0.1:4000/health/ready',
      // repeated runs sign in several times per minute from one IP; the limiter has its own integration test
      env: { ...serviceEnv, AUTH_RATE_LIMIT_ENABLED: process.env.E2E_AUTH_RATE_LIMIT ?? 'false' },
      reuseExistingServer,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      name: 'billing-service',
      command: 'node dist/main.js',
      cwd: resolve(apps, 'billing-service'),
      url: 'http://127.0.0.1:4300/health/ready',
      // every browser request reaches billing from the web server's address (no trusted proxy): per-IP limits would be global
      env: { ...serviceEnv, ...fakeProviderEnv, PUBLIC_PLANS_RATE_LIMIT: '10000', WEBHOOK_RATE_LIMIT: '10000' },
      reuseExistingServer,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      name: 'worker',
      command: 'node dist/main.js',
      cwd: resolve(apps, 'worker'),
      url: 'http://127.0.0.1:4400/health/ready',
      env: { LOG_LEVEL: serviceEnv.LOG_LEVEL, OTEL_EXPORTER_OTLP_ENDPOINT: '', ...fakeProviderEnv },
      reuseExistingServer,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
    {
      name: 'web',
      command: `pnpm exec next start --port ${WEB_PORT}`,
      cwd: __dirname,
      url: `${BASE_URL}/`,
      reuseExistingServer,
      timeout: 60_000,
      stdout: 'ignore',
      stderr: 'pipe',
    },
  ],
});
