// Loads .env.local then .env into the Jest sandbox's process.env (never overriding variables that are
// already set, e.g. in CI). util.parseEnv is used because process.loadEnvFile writes to the real
// process environment, not to the per-test-file copy Jest exposes.
const { existsSync, readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');

for (const file of ['.env.local', '.env']) {
  if (!existsSync(file)) continue;
  for (const [key, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
process.env.NODE_ENV = 'test';
// Integration suites exercise payments through the (opt-in) FakePaymentProvider (SECURITY-REVIEW-P11 R-5).
process.env.FAKE_PAYMENT_PROVIDER_ENABLED ??= 'true';
