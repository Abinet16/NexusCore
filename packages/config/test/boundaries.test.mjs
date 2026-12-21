// Proves the service boundary lint rules (docs/ARCHITECTURE.md §4.1) reject forbidden imports.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';

import { createConfig } from '../eslint/index.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures', 'boundaries');

/** Lint one fixture under a given boundary; returns boundary-rule messages. */
async function lintAs(boundary, fixture) {
  const eslint = new ESLint({
    cwd: here,
    overrideConfigFile: true,
    overrideConfig: createConfig({ boundary }),
  });
  const filePath = join(fixtures, fixture);
  const [result] = await eslint.lintText(readFileSync(filePath, 'utf8'), { filePath });
  return result.messages.filter((m) => m.ruleId === 'no-restricted-imports' || m.ruleId === 'no-restricted-syntax');
}

const forbidden = [
  ['core-api', 'core-api-imports-db-billing.ts'],
  ['core-api', 'core-api-relative-db-billing.ts'],
  ['core-api', 'core-api-dynamic-db-billing.ts'],
  ['billing-service', 'billing-service-imports-db-core.ts'],
  ['web', 'web-imports-db-core.ts'],
  ['web', 'web-imports-db-billing.ts'],
  ['worker', 'worker-imports-db-core.ts'],
  ['worker', 'worker-imports-core-api-internals.ts'],
  ['worker', 'worker-imports-web.ts'],
  ['plugin', 'plugin-imports-core-internals.ts'],
];

for (const [boundary, fixture] of forbidden) {
  test(`${boundary}: ${fixture} fails lint`, async () => {
    const messages = await lintAs(boundary, fixture);
    assert.ok(messages.length > 0, `expected a boundary violation in ${fixture}`);
    assert.equal(messages[0].severity, 2);
    assert.match(messages[0].message, /Service boundary violation/);
  });
}

test('core-api: contracts + db-core is allowed', async () => {
  assert.deepEqual(await lintAs('core-api', 'core-api-allowed.ts'), []);
});

test('billing-service: contracts + db-billing is allowed', async () => {
  assert.deepEqual(await lintAs('billing-service', 'billing-service-allowed.ts'), []);
});

test('plugin: SDK (server + web entries), service-kit and contracts are allowed', async () => {
  assert.deepEqual(await lintAs('plugin', 'plugin-allowed.ts'), []);
});

test('worker: domain libraries + contracts + service-kit are allowed', async () => {
  assert.deepEqual(await lintAs('worker', 'worker-allowed.ts'), []);
});

test('the same db-billing import is allowed for billing-service but not core-api', async () => {
  assert.equal((await lintAs('billing-service', 'core-api-imports-db-billing.ts')).length, 0);
  assert.ok((await lintAs('core-api', 'core-api-imports-db-billing.ts')).length > 0);
});

test('unknown boundary throws', () => {
  assert.throws(() => createConfig({ boundary: 'nope' }), /unknown boundary/);
});
