#!/usr/bin/env node
/**
 * `pnpm docs:check-refs` — keeps the guides honest. For every Markdown file in docs/guides/ (and the root README.md) it
 * extracts the inline `code spans` and the relative Markdown links and asserts that what they point at still exists:
 *
 *   paths      `apps/core-api/src/main.ts`, `plugins/reporting/manifest.ts`, `docs/OPERATIONS.md`  -> the file/dir exists
 *              (spans containing `<…>`, `*`, `{…}` or spaces are templates/globs and are skipped; `:123` / `#anchor` suffixes are dropped)
 *   commands   `pnpm docs:openapi`, `pnpm --filter @nexuscore/web test:e2e`                         -> the script exists in the
 *              root package.json / in that workspace package (pnpm built-ins such as install, exec, add are accepted)
 *   env vars   `SWAGGER_ENABLED`, `AUTH_TRUSTED_PROXIES` (UPPER_SNAKE)                              -> the name occurs in a tracked
 *              source/config file outside docs/guides
 *   symbols    `defineManifest`, `PLUGIN_DB`, `ModuleLifecycleHooks` (camelCase/PascalCase words)   -> the identifier occurs in a
 *              tracked source file (docs excluded) — or is in EXTERNAL_WORDS below
 *   links      [text](../OPERATIONS.md#anchor)                                                       -> target file exists
 *
 * Fenced code blocks are scanned for `pnpm …` lines and repo paths after `cat|cp|edit` too, but only inline spans and links
 * are failures when unresolved. Exit code 1 lists every broken reference. Runs in CI (job `verify`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rel = (p) => relative(root, p);

/** Words that look like identifiers but are products/standards/placeholders, not repo symbols. */
const EXTERNAL_WORDS = new Set([
  'OpenAPI', 'GitHub', 'PostgreSQL', 'TypeScript', 'JavaScript', 'NestJS', 'NextJS', 'Next.js', 'BullMQ', 'Prisma', 'Mailpit',
  'Grafana', 'Prometheus', 'Docker', 'Compose', 'Redocly', 'Playwright', 'Turborepo', 'ArifPay', 'Chapa', 'Stripe',
  'NexusCore', 'PLATFORM_ADMIN', 'PLATFORM_SUPPORT', 'README', 'TOTP', 'OTLP', 'SMTP', 'POSTGRES', 'HTTP', 'JSON', 'NULL',
  'BETTER_AUTH_SECRET', 'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'CSV', 'RLS', 'UUID', 'FORCE', 'ENABLE',
  'OPENAPI', 'ESLint', 'GitHub', 'Zod', 'MyModule', 'MeetingNotes', 'MnNote', 'MeetingNotesModule', 'MeetingNotesController', 'MeetingNotesService', 'MeetingNotesRepository', 'suffixIcon',
  'mnNote', 'mnNotes',
]);

/** The BUILDING-A-MODULE tutorial's example module: its paths and package intentionally do not exist. */
const TUTORIAL_EXAMPLE = /meeting-notes/;

const PNPM_BUILTINS = new Set(['install', 'i', 'add', 'remove', 'exec', 'dlx', 'run', 'audit', 'why', 'list', 'ls', 'update', 'up', 'store', 'deploy', 'rebuild', 'prune', 'outdated', 'link', 'unlink', 'test', 'start']);

const TOP = new Set(['apps', 'packages', 'plugins', 'docs', 'scripts', 'infra', 'e2e', 'load', '.github', '.claude']);
const ROOT_FILES = new Set(['README.md', 'package.json', 'compose.yaml', 'turbo.json', 'pnpm-workspace.yaml', 'tsconfig.base.json', '.env.example', '.nvmrc']);

function listMarkdown() {
  const files = [join(root, 'README.md')];
  const dir = join(root, 'docs', 'guides');
  if (existsSync(dir)) for (const f of readdirSync(dir)) if (f.endsWith('.md')) files.push(join(dir, f));
  return files.filter(existsSync);
}

// ---- corpus of tracked non-doc files (for env var / symbol lookups) -------------------------------------------------
const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\n').filter(Boolean);
const SOURCE = /\.(ts|tsx|mjs|cjs|js|json|ya?ml|sql|prisma|sh|env|example|toml|Dockerfile|conf|Caddyfile)$|(^|\/)(Dockerfile|Caddyfile)/;
let corpus = '';
for (const f of tracked) {
  if (f.startsWith('docs/guides/') || f === 'pnpm-lock.yaml' || f.endsWith('.openapi.json') || !SOURCE.test(f)) continue;
  try {
    if (statSync(join(root, f)).size > 2_000_000) continue;
    corpus += `${readFileSync(join(root, f), 'utf8')}\n`;
  } catch {
    /* deleted but tracked */
  }
}
const occurs = (word) => new RegExp(`(?<![A-Za-z0-9_])${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`).test(corpus);

// ---- workspace scripts ----------------------------------------------------------------------------------------------
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const workspaces = new Map();
for (const group of ['apps', 'packages', 'plugins']) {
  const dir = join(root, group);
  if (!existsSync(dir)) continue;
  for (const d of readdirSync(dir)) {
    const p = join(dir, d, 'package.json');
    if (existsSync(p)) {
      const pkg = JSON.parse(readFileSync(p, 'utf8'));
      workspaces.set(pkg.name, pkg);
    }
  }
}

const problems = [];
const fail = (file, what, why) => problems.push(`${rel(file)}: ${what} — ${why}`);

function checkPath(file, span) {
  let p = span.replace(/^\.\//, '').replace(/[:#].*$/, '').replace(/\/$/, '');
  if (!p || /[<>*{}\s$]/.test(p) || TUTORIAL_EXAMPLE.test(p)) return;
  const first = p.split('/')[0];
  if (!(TOP.has(first) || ROOT_FILES.has(p))) return;
  if (!/[./]/.test(p)) return;
  if (!existsSync(join(root, p))) fail(file, `path \`${span}\``, 'does not exist');
}

function checkPnpm(file, line) {
  const m = /^pnpm\s+(?:--filter\s+(\S+)\s+)?(?:(?:-r|--recursive|--frozen-lockfile)\s+)*([A-Za-z0-9:_.@/-]+)/.exec(line.trim());
  if (!m) return;
  const [, filter, cmd] = m;
  if (cmd.startsWith('-')) return;
  if (filter) {
    if (TUTORIAL_EXAMPLE.test(filter)) return;
    const pkg = workspaces.get(filter);
    if (!pkg) return fail(file, `\`${line}\``, `unknown workspace package ${filter}`);
    if (!PNPM_BUILTINS.has(cmd) && !pkg.scripts?.[cmd]) fail(file, `\`${line}\``, `${filter} has no script "${cmd}"`);
    return;
  }
  if (!PNPM_BUILTINS.has(cmd) && !rootPkg.scripts?.[cmd]) fail(file, `\`${line}\``, `root package.json has no script "${cmd}"`);
}

function checkSpan(file, span) {
  const s = span.trim();
  if (!s) return;
  if (s.startsWith('pnpm ')) return checkPnpm(file, s);
  if (/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+(=.*)?$/.test(s)) {
    const name = s.split('=')[0];
    if (!EXTERNAL_WORDS.has(name) && !occurs(name)) fail(file, `identifier \`${s}\``, 'not found in any tracked source/config file');
    return;
  }
  if (/\//.test(s) || ROOT_FILES.has(s)) return checkPath(file, s);
  const sym = /^([A-Za-z_$][A-Za-z0-9_$]*)(\(\))?$/.exec(s);
  if (sym && /[a-z]/.test(sym[1]) && /[A-Z]/.test(sym[1]) && sym[1].length > 4) {
    if (!EXTERNAL_WORDS.has(sym[1]) && !occurs(sym[1])) fail(file, `symbol \`${s}\``, 'not found in any tracked source file');
  }
}

let spans = 0;
for (const file of listMarkdown()) {
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  let fenced = false;
  lines.forEach((line) => {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
      return;
    }
    if (fenced) {
      const cmd = line.replace(/^\s*\$?\s*/, '');
      if (/^pnpm\s/.test(cmd)) checkPnpm(file, cmd.replace(/\s+#.*$/, '').replace(/\\$/, ''));
      return;
    }
    for (const m of line.matchAll(/`([^`]+)`/g)) {
      spans++;
      checkSpan(file, m[1]);
    }
    for (const m of line.matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = m[1];
      if (/^(https?:|mailto:|#)/.test(target)) continue;
      const path = resolve(dirname(file), target.replace(/#.*$/, ''));
      if (!existsSync(path)) fail(file, `link (${target})`, 'target does not exist');
    }
  });
}

if (problems.length) {
  console.error(`Broken documentation references (${problems.length}):\n  - ${[...new Set(problems)].join('\n  - ')}`);
  process.exit(1);
}
console.log(`docs references OK (${listMarkdown().map(rel).join(', ')}; ${spans} code spans checked)`);
