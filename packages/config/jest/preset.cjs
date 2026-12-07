/**
 * Shared Jest preset (TypeScript via SWC, CommonJS output).
 * Usage in a package's jest.config.cjs:
 *   module.exports = { ...require('@nexuscore/config/jest'), roots: ['<rootDir>/src'] };
 */
/** @type {import('jest').Config} */
module.exports = {
  testEnvironment: 'node',
  transform: {
    '^.+\\.(t|j)sx?$': [
      require.resolve('@swc/jest'),
      {
        jsc: {
          parser: { syntax: 'typescript', decorators: true },
          transform: { legacyDecorator: true, decoratorMetadata: true },
          target: 'es2022',
        },
        module: { type: 'commonjs' },
      },
    ],
  },
  // ESM-style relative imports with explicit `.js` extensions resolve to the `.ts` source.
  moduleNameMapper: { '^(\\.{1,2}/.*)\\.js$': '$1' },
  moduleFileExtensions: ['ts', 'tsx', 'js', 'cjs', 'mjs', 'json'],
  testMatch: ['**/__tests__/**/*.test.ts', '**/*.spec.ts'],
  clearMocks: true,
};
