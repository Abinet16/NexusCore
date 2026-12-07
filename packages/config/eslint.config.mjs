import { createConfig } from './eslint/index.mjs';

// Boundary fixtures are linted by test/boundaries.test.mjs (they intentionally fail).
export default createConfig({ ignores: ['test/fixtures/**'] });
