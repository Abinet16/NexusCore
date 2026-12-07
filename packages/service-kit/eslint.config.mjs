import { createConfig } from '@nexuscore/config/eslint';

export default [
  ...createConfig({ boundary: 'service-kit' }),
  // NestJS DI reads constructor parameter types from emitted decorator metadata: tell
  // consistent-type-imports so it does not turn injected classes into type-only imports.
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true } },
  },
];
