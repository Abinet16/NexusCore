// @ts-check
/**
 * @nexuscore/config/eslint — shared ESLint flat config.
 *
 * Service boundaries (docs/ARCHITECTURE.md §4.1, ADR-0012/0013):
 *   core-api        ⟂ db-billing, billing-service
 *   billing-service ⟂ db-core, core-api
 *   worker          ⟂ web, db-* directly; core-api / billing-service only via their `/domain` entry
 *   web             ⟂ db-*, server apps, @prisma/client
 *   db-core         ⟂ db-billing (and vice versa), apps
 *   ui              ⟂ db-*, apps, server kits (browser-safe React only)
 *   contracts       ⟂ every other workspace package
 *   plugin          ⟂ db-*, core-api, billing-service, worker, observability, apps/**, @prisma/client (first-party modules: SDK only)
 *
 * Tenant data access (docs/MULTI-TENANCY.md §4.2, P3-6) — `dataAccess: true` (core-api, billing-service):
 *   the Prisma client (`PrismaService`, `PrismaClient`) may only be imported by repositories/adapters
 *   (`infrastructure/*.repository.ts`, `infrastructure/*.adapter.ts`), the DatabaseModule (`src/database/**`),
 *   the domain-library module (`src/domain/**`), CLI seed commands (`src/cli/**`) and tests. Services get
 *   data through repositories (tenant-scoped client) and transactions through `TransactionHost`.
 *
 * Usage (eslint.config.mjs in a package):
 *   import { createConfig } from '@nexuscore/config/eslint';
 *   export default createConfig({ boundary: 'core-api', dataAccess: true });
 */
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const APPS = ['core-api', 'billing-service', 'worker', 'web'];
const DB = ['db-core', 'db-billing'];

/**
 * Forbidden workspace targets per boundary. A target `x` forbids `@nexuscore/x`,
 * any deep import `@nexuscore/x/...`, and relative paths into a directory named `x`
 * (e.g. `../../packages/db-billing/src`).
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const BOUNDARY_RULES = Object.freeze({
  'core-api': ['db-billing', 'billing-service', 'worker', 'web'],
  'billing-service': ['db-core', 'core-api', 'worker', 'web'],
  // The worker reaches both schemas only through the domain libraries (ARCHITECTURE §4.1, §9).
  worker: ['web', ...DB],
  web: [...DB, 'core-api', 'billing-service', 'worker', 'service-kit', 'observability'],
  'db-core': ['db-billing', ...APPS],
  'db-billing': ['db-core', ...APPS],
  'service-kit': [...DB, ...APPS],
  observability: [...DB, ...APPS],
  'plugin-sdk': [...DB, ...APPS, 'service-kit', 'observability', 'ui'],
  // First-party module packages (plugins/*): only SDK + contracts + the shared service-kit helpers (RequirePermissions,
  // AppException, Zod DTOs). The `web` app is not listed (the glob `**/web` would also match `@nexuscore/plugin-sdk/web`);
  // `**/apps/**` (EXTRA_FORBIDDEN) covers relative reaches into apps.
  plugin: [...DB, 'core-api', 'billing-service', 'worker', 'observability'],
  ui: [...DB, ...APPS, 'service-kit', 'observability'],
  contracts: [...DB, ...APPS, 'service-kit', 'observability', 'ui', 'plugin-sdk'],
});

/** Extra modules forbidden per boundary (gitignore-style groups; `!` re-allows). */
const EXTRA_FORBIDDEN = Object.freeze({
  plugin: ['**/apps/**', '@prisma/client', '@prisma/client/*'],
  web: ['@prisma/client', '@prisma/client/*'],
  contracts: ['@prisma/client', '@prisma/client/*'],
  worker: ['@prisma/client', '@prisma/client/*', '**/apps/core-api/**', '**/apps/billing-service/**'],
});

/** Regex-restricted specifiers per boundary (cases a glob group cannot express). */
const REGEX_FORBIDDEN = Object.freeze({
  // only the `/domain` library entry of each HTTP service (ARCHITECTURE §4.1)
  worker: {
    regex: '^@nexuscore/(core-api|billing-service)(?!/domain$)(/.*)?$',
    message:
      'Service boundary violation: "worker" may import core-api / billing-service only via their `/domain` entry (docs/ARCHITECTURE.md §4.1).',
  },
});

/** @param {string} s */
const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&');

/** Files allowed to import the Prisma client when `dataAccess` is on (see file header). */
export const DATA_ACCESS_ALLOWED = Object.freeze([
  'src/**/infrastructure/**/*.repository.ts',
  'src/**/infrastructure/**/*.adapter.ts',
  'src/database/**',
  'src/domain/**',
  'src/cli/**',
  'src/**/__tests__/**',
]);

const DATA_ACCESS_MESSAGE =
  'Tenant data access: only repositories (infrastructure/*.repository.ts), adapters, the DatabaseModule and seeds may use the Prisma client (docs/MULTI-TENANCY.md §4.2). Inject a repository / TransactionHost instead.';

/** @type {{ group: string[], importNames: string[], message: string }[]} */
export const DATA_ACCESS_PATTERNS = [
  {
    group: ['**/database/prisma.service', '**/database/prisma.service.js'],
    importNames: ['PrismaService'],
    message: DATA_ACCESS_MESSAGE,
  },
  {
    group: ['@nexuscore/db-core', '@nexuscore/db-billing', '@prisma/client'],
    importNames: ['PrismaClient'],
    message: DATA_ACCESS_MESSAGE,
  },
];

/**
 * Build the no-restricted-imports / no-restricted-syntax rules for one boundary.
 * @param {string} boundary
 * @param {{ extraPatterns?: object[] }} [options]
 * @returns {import('eslint').Linter.RulesRecord}
 */
export function boundaryRules(boundary, options = {}) {
  const targets = BOUNDARY_RULES[boundary];
  if (!targets) {
    throw new Error(
      `@nexuscore/config/eslint: unknown boundary "${boundary}". Known: ${Object.keys(BOUNDARY_RULES).join(', ')}`,
    );
  }
  const extra = /** @type {Record<string, string[]>} */ (EXTRA_FORBIDDEN)[boundary] ?? [];
  /** @type {({ group: string[], message: string } | { regex: string, message: string })[]} */
  const patterns = targets.map((t) => ({
    group: [`@nexuscore/${t}`, `@nexuscore/${t}/*`, `**/${t}`, `**/${t}/**`],
    message: `Service boundary violation: "${boundary}" must not import "${t}" (docs/ARCHITECTURE.md §4.1). Use @nexuscore/contracts, an internal API or an event instead.`,
  }));
  if (extra.length > 0) {
    patterns.push({
      group: extra,
      message: `Service boundary violation: "${boundary}" must not import ${extra[0]} (docs/ARCHITECTURE.md §4.1).`,
    });
  }
  const regexRule = /** @type {Record<string, { regex: string, message: string }>} */ (REGEX_FORBIDDEN)[boundary];
  if (regexRule) patterns.push(regexRule);
  for (const extraPattern of options.extraPatterns ?? []) patterns.push(/** @type {never} */ (extraPattern));
  // Dynamic import()/require() with a literal specifier are checked too. esquery regex literals
  // cannot contain "/", so the path separator is written as \x2F.
  const re = targets.map((t) => `(^|\\x2F)${escapeRegExp(t)}($|\\x2F)`).join('|');
  const syntaxMessage = `Service boundary violation: "${boundary}" must not import ${targets.join(', ')} (docs/ARCHITECTURE.md §4.1).`;
  return {
    'no-restricted-imports': ['error', { patterns }],
    'no-restricted-syntax': [
      'error',
      { selector: `ImportExpression[source.value=/${re}/]`, message: syntaxMessage },
      { selector: `CallExpression[callee.name='require'][arguments.0.value=/${re}/]`, message: syntaxMessage },
    ],
  };
}

/**
 * @param {{ boundary?: keyof typeof BOUNDARY_RULES | string, ignores?: string[], node?: boolean, browser?: boolean, dataAccess?: boolean }} [options]
 * @returns {import('typescript-eslint').ConfigArray}
 */
export function createConfig(options = {}) {
  const { boundary, ignores = [], node = true, browser = false, dataAccess = false } = options;
  if (dataAccess && !boundary) throw new Error('@nexuscore/config/eslint: dataAccess requires a boundary');
  return tseslint.config(
    {
      ignores: [
        '**/node_modules/**',
        '**/dist/**',
        '**/coverage/**',
        '**/.turbo/**',
        '**/.next/**',
        '**/src/generated/**',
        '**/prisma/migrations/**',
        ...ignores,
      ],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
      languageOptions: {
        ecmaVersion: 2023,
        sourceType: 'module',
        globals: { ...(node ? globals.node : {}), ...(browser ? globals.browser : {}) },
      },
      linterOptions: { reportUnusedDisableDirectives: 'error' },
      rules: {
        '@typescript-eslint/no-explicit-any': 'error',
        '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
        '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
        eqeqeq: ['error', 'always'],
        'no-console': ['warn', { allow: ['warn', 'error'] }],
        ...(boundary ? boundaryRules(boundary) : {}),
      },
    },
    // Same rule name → the later block must repeat the boundary patterns (flat config replaces options).
    ...(dataAccess && boundary
      ? [
          {
            files: ['src/**/*.ts'],
            ignores: [...DATA_ACCESS_ALLOWED],
            rules: {
              'no-restricted-imports': boundaryRules(boundary, { extraPatterns: DATA_ACCESS_PATTERNS })[
                'no-restricted-imports'
              ],
            },
          },
        ]
      : []),
    {
      files: ['**/*.cjs'],
      languageOptions: { sourceType: 'commonjs', globals: globals.node },
      rules: { '@typescript-eslint/no-require-imports': 'off' },
    },
    prettier,
  );
}

export default createConfig;
