/**
 * Unit tests (node) for framework-free modules and component tests (jsdom, Testing Library) for forms,
 * hooks and shells. Component test files opt into jsdom with a `@jest-environment jsdom` docblock.
 */
const preset = require('@nexuscore/config/jest');

// same @swc/jest transformer as the shared preset (resolved there), with TSX + the automatic JSX runtime
const swcTsx = [
  preset.transform['^.+\\.(t|j)sx?$'][0],
  {
    jsc: {
      parser: { syntax: 'typescript', tsx: true },
      transform: { react: { runtime: 'automatic' } },
      target: 'es2022',
    },
    module: { type: 'commonjs' },
  },
];

module.exports = {
  ...preset,
  roots: ['<rootDir>/src'],
  transform: { ...preset.transform, '^.+\\.(t|j)sx?$': swcTsx },
  testMatch: ['**/__tests__/**/*.test.ts', '**/__tests__/**/*.test.tsx'],
  // component tests render Ant Design forms in jsdom; give them headroom when turbo runs tasks in parallel
  testTimeout: 20_000,
  setupFilesAfterEnv: ['<rootDir>/src/test/setup.ts'],
  moduleNameMapper: {
    ...preset.moduleNameMapper,
    '^@/(.*)$': '<rootDir>/src/$1',
    '\\.css$': '<rootDir>/src/test/style-stub.cjs',
  },
};
