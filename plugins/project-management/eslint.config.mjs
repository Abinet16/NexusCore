import { createConfig } from '@nexuscore/config/eslint';

export default [
  ...createConfig({ boundary: 'plugin', browser: true }),
  // NestJS DI reads constructor parameter types from emitted decorator metadata.
  {
    files: ['**/*.ts'],
    languageOptions: { parserOptions: { emitDecoratorMetadata: true, experimentalDecorators: true } },
  },
];
