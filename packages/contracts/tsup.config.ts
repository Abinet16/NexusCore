import { defineConfig } from 'tsup';

export default defineConfig((options) => ({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  sourcemap: true,
  // `pnpm dev` (watch): never wipe dist/ — dependents compiling in parallel would miss the types.
  clean: !options.watch,
  target: 'es2022',
  treeshake: true,
}));
