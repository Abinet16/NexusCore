/** Integration tests: need Compose Postgres (migrated) + Redis — see .env.example. */
module.exports = {
  ...require('@nexuscore/config/jest'),
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.int.test.ts'],
  setupFiles: ['<rootDir>/test/load-env.cjs'],
  testTimeout: 30000,
};
