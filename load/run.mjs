/**
 * Load scenarios (docs/PERFORMANCE.md). Needs a running stack (core-api :4000/:4100, billing-service :4300, worker)
 * and `pnpm load:seed`. Every scenario runs twice with autocannon:
 *   - "target":     fixed 50 rps (PRD NFR: p95 < 300 ms for authenticated reads at 50 rps on one instance)
 *   - "saturation": unthrottled, to show headroom and where latency bends
 * Then a mixed workload (weighted blend of all scenarios; core and billing traffic are driven by two parallel
 * autocannon instances because autocannon targets one origin each), the authz-cache hit ratio and a live check that
 * an RBAC change is effective on the very next request.
 *
 *   pnpm load [-- --only members,me] [--rate 50] [--duration 20] [--connections 10] [--saturation-seconds 10]
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import autocannon from 'autocannon';

import {
  authzCacheStats,
  BILLING_URL,
  Client,
  CORE_URL,
  LOAD_DIR,
  ORIGIN,
  readFixture,
  restoreAdmin,
  sleep,
} from './lib/common.mjs';

const { values: args } = parseArgs({
  options: {
    only: { type: 'string' },
    rate: { type: 'string', default: '50' },
    duration: { type: 'string', default: '20' },
    connections: { type: 'string', default: '10' },
    'saturation-seconds': { type: 'string', default: '10' },
    'keep-admin-2fa': { type: 'boolean', default: false },
  },
});
const RATE = +args.rate;
const DURATION = +args.duration;
const CONNECTIONS = +args.connections;
const SAT_SECONDS = +args['saturation-seconds'];

const fixture = readFixture();
if (!fixture?.orgs?.length) throw new Error('no fixture: run `pnpm load:seed` first');
const { orgs, admin } = fixture;

// ---- request builders -------------------------------------------------------------------------------------
const hdr = (cookie, extra = {}) => ({ cookie, origin: ORIGIN, ...extra });
/** Every (org, user) pair: owner + members. */
const users = orgs.flatMap((o) => [o.owner, ...o.members].map((u) => ({ ...u, org: o })));
const get = (path, u) => ({ method: 'GET', path, headers: hdr(u.cookie) });
const memberUsers = orgs.flatMap((o) => o.members.map((u) => ({ ...u, org: o })));

const SCENARIOS = {
  me: { base: CORE_URL, requests: () => users.map((u) => get('/api/v1/me', u)) },
  context: { base: CORE_URL, requests: () => users.map((u) => get(`/api/v1/orgs/${u.org.orgId}/context`, u)) },
  members: {
    base: CORE_URL,
    requests: () => users.map((u) => get(`/api/v1/orgs/${u.org.orgId}/members?page=1&pageSize=20`, u)),
  },
  'task-create': {
    base: CORE_URL,
    mutation: true,
    requests: () =>
      memberUsers.map((u, i) => ({
        method: 'POST',
        path: `/api/v1/orgs/${u.org.orgId}/m/project-management/projects/${u.org.projectIds[i % u.org.projectIds.length]}/tasks`,
        headers: hdr(u.cookie, { 'content-type': 'application/json' }),
        body: JSON.stringify({ title: 'load task' }),
      })),
  },
  'billing-subscription': {
    base: BILLING_URL,
    requests: () => orgs.map((o) => get(`/api/v1/orgs/${o.orgId}/billing/subscription`, o.owner)),
  },
  'billing-usage': {
    base: BILLING_URL,
    requests: () => orgs.map((o) => get(`/api/v1/orgs/${o.orgId}/billing/usage`, o.owner)),
  },
  'billing-invoices': {
    base: BILLING_URL,
    requests: () => orgs.map((o) => get(`/api/v1/orgs/${o.orgId}/billing/invoices`, o.owner)),
  },
  'module-projects': {
    base: CORE_URL,
    requests: () =>
      users.map((u) => get(`/api/v1/orgs/${u.org.orgId}/m/project-management/projects?page=1&pageSize=20`, u)),
  },
  'admin-orgs': {
    base: CORE_URL,
    requests: () => [get('/api/v1/admin/organizations?page=1&pageSize=20', { cookie: admin.cookie })],
  },
};
/** Mixed profile: share of traffic per scenario (reads dominate, 5 % writes). */
const MIX = {
  me: 20,
  context: 15,
  members: 15,
  'module-projects': 20,
  'task-create': 5,
  'billing-subscription': 10,
  'billing-usage': 4,
  'billing-invoices': 5,
  'admin-orgs': 6,
};

// ---- runner -----------------------------------------------------------------------------------------------
const pct = (sorted, p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null;

function drive({ base, requests, seconds, rate, connections, amount }) {
  const latencies = [];
  const statuses = {};
  return new Promise((resolve, reject) => {
    const instance = autocannon(
      {
        url: base,
        requests,
        connections,
        ...(amount ? { amount } : { duration: seconds }),
        ...(rate ? { overallRate: rate } : {}),
        timeout: 30,
      },
      (err, result) => (err ? reject(err) : resolve({ result, latencies, statuses })),
    );
    instance.on('response', (_client, statusCode, _bytes, ms) => {
      latencies.push(ms);
      statuses[statusCode] = (statuses[statusCode] ?? 0) + 1;
    });
  });
}

function summarise({ result, latencies, statuses }) {
  const sorted = latencies.slice().sort((a, b) => a - b);
  const total = latencies.length;
  const bad =
    Object.entries(statuses).reduce((n, [s, c]) => n + (+s >= 400 ? c : 0), 0) + result.errors + result.timeouts;
  return {
    requests: total,
    rps: +(total / result.duration).toFixed(1),
    p50: pct(sorted, 50),
    p95: pct(sorted, 95),
    p99: pct(sorted, 99),
    max: sorted.at(-1) ?? null,
    errorRate: total + result.errors + result.timeouts ? bad / (total + result.errors + result.timeouts) : 0,
    statuses,
    errors: result.errors,
    timeouts: result.timeouts,
  };
}

const cacheDelta = (a, b) => {
  const d = (k) => ({ hits: b[k].hits - a[k].hits, misses: b[k].misses - a[k].misses });
  const set = d('set');
  const catalog = d('catalog');
  const ratio = (x) => (x.hits + x.misses ? x.hits / (x.hits + x.misses) : null);
  return { set: { ...set, hitRatio: ratio(set) }, catalog: { ...catalog, hitRatio: ratio(catalog) } };
};

async function scenario(name, def) {
  const reqs = def.requests();
  const out = { name, mutation: !!def.mutation };
  // warm-up: every (user, org) request once, sequentially → permission sets cached, JIT/pools warm. Without it the
  // first seconds show a cold-start stampede (all connections miss the same keys together; see docs/PERFORMANCE.md).
  await drive({ base: def.base, requests: reqs, amount: reqs.length * 2, connections: 1 });
  const before = await authzCacheStats();
  out.target = summarise(
    await drive({ base: def.base, requests: reqs, seconds: DURATION, rate: RATE, connections: CONNECTIONS }),
  );
  out.cache = cacheDelta(before, await authzCacheStats());
  out.saturation = summarise(
    await drive({ base: def.base, requests: reqs, seconds: SAT_SECONDS, connections: CONNECTIONS * 2 }),
  );
  return out;
}

function mixed(totalRate, seconds, connections) {
  const split = (base) => {
    const entries = Object.entries(MIX).filter(([n]) => SCENARIOS[n].base === base);
    const requests = [];
    for (const [n, weight] of entries) {
      const r = SCENARIOS[n].requests();
      for (let i = 0; i < weight * 10; i++) requests.push(r[i % r.length]); // deterministic spread over users/orgs
    }
    // deterministic shuffle so the weighted blend interleaves
    let seed = 42;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
    for (let i = requests.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [requests[i], requests[j]] = [requests[j], requests[i]];
    }
    const share = entries.reduce((s, [, w]) => s + w, 0) / Object.values(MIX).reduce((s, w) => s + w, 0);
    return { requests, share };
  };
  const core = split(CORE_URL);
  const billing = split(BILLING_URL);
  const run = async ({ requests, share }, base) =>
    summarise(
      await drive({
        base,
        requests,
        seconds,
        rate: totalRate ? Math.max(1, Math.round(totalRate * share)) : undefined,
        connections: Math.max(2, Math.round(connections * share)),
      }),
    );
  return Promise.all([run(core, CORE_URL), run(billing, BILLING_URL)]).then(([c, b]) => ({
    core: c,
    billing: b,
    coreShare: core.share,
  }));
}

// ---- RBAC change is effective on the next request (live check; the int suites cover it in depth) -------------
async function invalidationCheck() {
  const org = orgs[0];
  const index = org.members.findIndex((_, i) => i % 3 !== 0); // members seeded without the custom viewer role
  const member = org.members[index];
  const owner = Client.fromCookie(org.owner.cookie);
  const m = Client.fromCookie(member.cookie);
  const probe = () => m.get(`/api/v1/orgs/${org.orgId}/roles`).then((r) => r.status);
  const steps = [];
  steps.push(['before: member without roles.read -> GET /roles', await probe(), 403]);
  const a = await owner.ok('POST', `/api/v1/orgs/${org.orgId}/members/${member.membershipId}/roles`, {
    roleId: org.roleIds.viewer,
  });
  steps.push(['after assigning custom role (next request)', await probe(), 200]);
  await owner.ok('DELETE', `/api/v1/orgs/${org.orgId}/members/${member.membershipId}/roles/${a.id}`);
  steps.push(['after removing it (next request)', await probe(), 403]);
  return steps.map(([what, got, expected]) => ({ what, got, expected, ok: got === expected }));
}

/** Background RBAC writes (each bumps the org's authz_version → every member's cached set goes stale once). */
function startChurn(everyMs) {
  const org = orgs[0];
  const owner = Client.fromCookie(org.owner.cookie);
  const member = org.members[1];
  let stopped = false;
  let bumps = 0;
  const loop = (async () => {
    while (!stopped) {
      const a = await owner.post(`/api/v1/orgs/${org.orgId}/members/${member.membershipId}/roles`, {
        roleId: org.roleIds.viewer,
      });
      if (a.status === 201) {
        bumps++;
        await sleep(everyMs);
        await owner.request(
          'DELETE',
          `/api/v1/orgs/${org.orgId}/members/${member.membershipId}/roles/${a.body.data.id}`,
        );
        bumps++;
      }
      await sleep(everyMs);
    }
  })();
  return async () => {
    stopped = true;
    await loop;
    return bumps;
  };
}

// ---- main -------------------------------------------------------------------------------------------------
const only = args.only?.split(',');
const names = Object.keys(SCENARIOS).filter((n) => !only || only.includes(n));
const results = {
  startedAt: new Date().toISOString(),
  config: { RATE, DURATION, CONNECTIONS, SAT_SECONDS, orgs: orgs.length, users: users.length },
  scenarios: [],
};
const cacheStart = await authzCacheStats();

for (const name of names) {
  process.stderr.write(`scenario ${name} ...\n`);
  results.scenarios.push(await scenario(name, SCENARIOS[name]));
}
if (!only) {
  process.stderr.write('mixed (target rate) ...\n');
  const before = await authzCacheStats();
  results.mixedTarget = await mixed(RATE, DURATION * 3, CONNECTIONS);
  results.mixedTarget.cache = cacheDelta(before, await authzCacheStats());
  process.stderr.write('mixed with RBAC churn ...\n');
  const beforeChurn = await authzCacheStats();
  const stopChurn = startChurn(500);
  results.mixedChurn = await mixed(RATE, DURATION * 3, CONNECTIONS);
  results.mixedChurn.versionBumps = await stopChurn();
  results.mixedChurn.cache = cacheDelta(beforeChurn, await authzCacheStats());
  process.stderr.write('mixed (saturation) ...\n');
  results.mixedSaturation = await mixed(0, SAT_SECONDS * 2, CONNECTIONS * 2);
  process.stderr.write('invalidation check ...\n');
  results.invalidation = await invalidationCheck();
}
results.cacheTotal = cacheDelta(cacheStart, await authzCacheStats());
results.cacheProcess = await authzCacheStats();

writeFileSync(join(LOAD_DIR, '.data', 'results.json'), JSON.stringify(results, null, 2));

// ---- report -----------------------------------------------------------------------------------------------
const f = (v) => (v === null || v === undefined ? '-' : v.toFixed(1));
const row = (label, s) =>
  `| ${label} | ${s.rps} | ${f(s.p50)} | ${f(s.p95)} | ${f(s.p99)} | ${(s.errorRate * 100).toFixed(2)} % |`;
const head = '| Scenario | RPS | p50 ms | p95 ms | p99 ms | errors |\n|---|---|---|---|---|---|';
console.log(`\n### Fixed ${RATE} rps (${DURATION} s, ${CONNECTIONS} connections)\n\n${head}`);
for (const s of results.scenarios) console.log(row(s.name, s.target));
if (results.mixedTarget) {
  console.log(row('mixed / core-api', results.mixedTarget.core));
  console.log(row('mixed / billing-service', results.mixedTarget.billing));
}
if (results.mixedChurn) {
  console.log(row('mixed + RBAC churn / core-api', results.mixedChurn.core));
  console.log(row('mixed + RBAC churn / billing-service', results.mixedChurn.billing));
}
console.log(`\n### Saturation (${SAT_SECONDS} s, ${CONNECTIONS * 2} connections, unthrottled)\n\n${head}`);
for (const s of results.scenarios) console.log(row(s.name, s.saturation));
if (results.mixedSaturation) {
  console.log(row('mixed / core-api', results.mixedSaturation.core));
  console.log(row('mixed / billing-service', results.mixedSaturation.billing));
}
const pctf = (r) => (r === null ? '-' : `${(r * 100).toFixed(2)} %`);
console.log(
  '\n### authz permission-set cache (core-api Redis lookups, fixed-rate runs)\n\n| Scenario | set hit ratio | set hits/misses | catalog hit ratio |\n|---|---|---|---|',
);
for (const s of results.scenarios)
  console.log(
    `| ${s.name} | ${pctf(s.cache.set.hitRatio)} | ${s.cache.set.hits}/${s.cache.set.misses} | ${pctf(s.cache.catalog.hitRatio)} |`,
  );
if (results.mixedTarget) {
  const c = results.mixedTarget.cache;
  console.log(`| mixed | ${pctf(c.set.hitRatio)} | ${c.set.hits}/${c.set.misses} | ${pctf(c.catalog.hitRatio)} |`);
}
if (results.mixedChurn) {
  const c = results.mixedChurn.cache;
  console.log(
    `| mixed + RBAC churn (${results.mixedChurn.versionBumps} authz_version bumps on 1 org) | ${pctf(c.set.hitRatio)} | ${c.set.hits}/${c.set.misses} | ${pctf(c.catalog.hitRatio)} |`,
  );
}
console.log(
  `\nWhole run: set ${pctf(results.cacheTotal.set.hitRatio)} (${results.cacheTotal.set.hits} hits / ${results.cacheTotal.set.misses} misses), catalog ${pctf(results.cacheTotal.catalog.hitRatio)}`,
);
if (results.invalidation) {
  console.log('\n### Invalidation (live)\n');
  for (const s of results.invalidation)
    console.log(`- ${s.ok ? 'PASS' : 'FAIL'}: ${s.what} -> ${s.got} (expected ${s.expected})`);
}

if (!args['keep-admin-2fa']) {
  await sleep(100);
  await restoreAdmin(fixture).catch((e) => console.error('admin restore failed:', e.message));
}
