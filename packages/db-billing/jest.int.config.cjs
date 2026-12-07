/** Integration tests: need a running Postgres with migrations applied (see .env.example). */
module.exports = {
  ...require('@nexuscore/config/jest'),
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.int.test.ts'],
  setupFiles: ['<rootDir>/scripts/load-env.cjs'],
  testTimeout: 30000,
};
