import nextPlugin from '@next/eslint-plugin-next';
import { createConfig } from '@nexuscore/config/eslint';

export default [
  ...createConfig({ boundary: 'web', browser: true, ignores: ['next-env.d.ts'] }),
  {
    files: ['**/*.{ts,tsx}'],
    plugins: { '@next/next': nextPlugin },
    rules: { ...nextPlugin.configs.recommended.rules, ...nextPlugin.configs['core-web-vitals'].rules },
  },
];
