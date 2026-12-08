/**
 * Shared Jest preset (TypeScript via SWC, CommonJS output).
 * Usage in a package's jest.config.cjs:
 *   module.exports = { ...require('@nexuscore/config/jest'), roots: ['<rootDir>/src'] };
 */
const swc = [
  require.resolve('@swc/jest'),
  {
    jsc: {
      parser: { syntax: 'typescript', decorators: true },
      transform: { legacyDecorator: true, decoratorMetadata: true },
      target: 'es2022',
    },
    module: { type: 'commonjs' },
  },
];

/**
 * ESM-only dependencies (e.g. Better Auth and its graph) that CommonJS test code `require()`s. Node ≥ 22.12
 * loads them natively at runtime (require(esm)); Jest only does so on Node ≥ 24.9, so on Node 22 they are
 * transpiled to CommonJS by SWC like our own sources.
 */
const ESM_PACKAGES = [
  'better-auth',
  '@better-auth',
  'better-call',
  '@better-fetch',
  'jose',
  'nanostores',
  '@noble',
  'defu',
  'rou3',
  'kysely',
  '@standard-schema',
  'uncrypto',
];

/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  transform: {
    '^.+\\.(t|j)sx?$': swc,
    '^.+\\.mjs$': swc,
  },
  // Everything in node_modules is left alone except the ESM-only packages above (pnpm layout aware).
  transformIgnorePatterns: [`/node_modules/(?!(\\.pnpm/[^/]+/node_modules/)?(${ESM_PACKAGES.join('|')})/)`],
  // ESM-style relative imports with explicit `.js` extensions resolve to the `.ts` source.
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'cjs', 'mjs', 'json'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/*.spec.ts'],
  clearMocks: true,
};
