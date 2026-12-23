#!/usr/bin/env node
/**
 * `pnpm docs:openapi` — generates the public OpenAPI documents of core-api and billing-service into docs/api/
 * WITHOUT a database, Redis or running service: the Nest module graph is built in preview mode (no provider is
 * instantiated) from the compiled `dist/` of each app, so run `pnpm build` first (CI does).
 *
 *   node scripts/docs/generate-openapi.mjs           write docs/api/*.openapi.json
 *   node scripts/docs/generate-openapi.mjs --check   exit 1 when the committed files differ (drift check, used by CI)
 *
 * The output is deterministic (stable key order from Nest, 2-space JSON, trailing newline). Internal `/internal/v1/**`
 * and Better Auth routes are excluded by the services (`@ApiExcludeController()`); this script additionally fails if any
 * path in a document is under `/internal`. (`/health/*` of the public listener is documented but is not routed at the edge.)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const check = process.argv.includes('--check');
const outDir = join(root, 'docs', 'api');

const targets = [
  { service: 'core-api', entry: 'apps/core-api/dist/openapi.js', fn: 'generateCoreApiOpenApi' },
  { service: 'billing-service', entry: 'apps/billing-service/dist/openapi.js', fn: 'generateBillingServiceOpenApi' },
];

let drift = false;
mkdirSync(outDir, { recursive: true });
for (const { service, entry, fn } of targets) {
  const file = join(root, entry);
  if (!existsSync(file)) {
    console.error(`${entry} not found — run \`pnpm build\` first.`);
    process.exit(1);
  }
  // Service modules are loaded from their own package so their dependencies resolve.
  const mod = await import(pathToFileURL(file).href);
  const doc = await mod[fn]();
  const leaked = Object.keys(doc.paths).filter((p) => /^\/internal(\/|$)/.test(p) || p.includes('/internal/'));
  if (leaked.length) {
    console.error(`${service}: internal paths leaked into the public spec: ${leaked.join(', ')}`);
    process.exit(1);
  }
  const json = `${JSON.stringify(doc, null, 2)}\n`;
  const out = join(outDir, `${service}.openapi.json`);
  const rel = relative(root, out);
  if (check) {
    const current = existsSync(out) ? readFileSync(out, 'utf8') : '';
    if (current !== json) {
      console.error(`${rel} is out of date — run \`pnpm docs:openapi\` and commit the result.`);
      drift = true;
    } else console.log(`${rel} up to date (${Object.keys(doc.paths).length} paths)`);
  } else {
    writeFileSync(out, json);
    console.log(`wrote ${rel} (${Object.keys(doc.paths).length} paths)`);
  }
}
process.exit(drift ? 1 : 0);
