// Proves the tenant data-access lint rule (docs/MULTI-TENANCY.md §4.2, P3-6): only repositories, adapters,
// the DatabaseModule, domain module, CLI seeds and tests may import the Prisma client.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';

import { createConfig } from '../eslint/index.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'data-access');

async function lint(relativePath, options = { boundary: 'core-api', dataAccess: true }) {
  const eslint = new ESLint({ cwd: root, overrideConfigFile: true, overrideConfig: createConfig(options) });
  const filePath = join(root, relativePath);
  const [result] = await eslint.lintText(readFileSync(filePath, 'utf8'), { filePath });
  return result.messages.filter((m) => m.ruleId === 'no-restricted-imports');
}

for (const file of [
  'src/modules/demo/application/demo.service.ts',
  'src/modules/demo/application/raw-client.service.ts',
]) {
  test(`service file importing the Prisma client fails lint: ${file}`, async () => {
    const messages = await lint(file);
    assert.equal(messages.length, 1);
    assert.match(messages[0].message, /Tenant data access/);
  });
}

for (const file of [
  'src/modules/demo/infrastructure/demo.repository.ts',
  'src/database/prisma.service.ts',
  'src/modules/demo/application/types-only.service.ts',
]) {
  test(`allowed: ${file}`, async () => {
    assert.deepEqual(await lint(file), []);
  });
}

test('boundary rules still apply inside the data-access block', async () => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: createConfig({ boundary: 'core-api', dataAccess: true }),
  });
  const filePath = join(root, 'src/modules/demo/application/demo.service.ts');
  const [result] = await eslint.lintText(
    "import { PrismaClient } from '@nexuscore/db-billing';\nexport const c = PrismaClient;\n",
    {
      filePath,
    },
  );
  const messages = result.messages.filter((m) => m.ruleId === 'no-restricted-imports');
  assert.ok(messages.some((m) => /Service boundary violation/.test(m.message)));
});

test('without dataAccess the rule is off', async () => {
  assert.deepEqual(await lint('src/modules/demo/application/demo.service.ts', { boundary: 'core-api' }), []);
});
