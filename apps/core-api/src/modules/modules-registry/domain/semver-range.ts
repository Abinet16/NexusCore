import { compareSemver, isSemver } from '@nexuscore/plugin-sdk';

type Cmp = { op: '>=' | '>' | '<=' | '<' | '='; version: string };

const PARTIAL = /^v?(\*|x|\d+)(?:\.(\*|x|\d+))?(?:\.(\*|x|\d+))?(?:-([0-9a-zA-Z.-]+))?$/;

function parsePartial(s: string): { nums: number[]; pre?: string } | null {
  const m = PARTIAL.exec(s.trim());
  if (!m) return null;
  const nums: number[] = [];
  for (const part of [m[1], m[2], m[3]]) {
    if (part === undefined || part === '*' || part === 'x') break;
    nums.push(Number(part));
  }
  return { nums, ...(m[4] ? { pre: m[4] } : {}) };
}

const v = (a: number, b = 0, c = 0, pre?: string) => `${a}.${b}.${c}${pre ? `-${pre}` : ''}`;

function comparators(token: string): Cmp[] | null {
  const m = /^(\^|~|>=|<=|>|<|=)?(.*)$/.exec(token);
  if (!m) return null;
  const op = m[1] ?? '';
  const p = parsePartial(m[2]!);
  if (!p) return null;
  const [a = 0, b = 0, c = 0] = p.nums;
  const n = p.nums.length;
  if (n === 0) return op === '<' ? [{ op: '<', version: '0.0.0' }] : [];
  const lower = v(a, b, c, p.pre);
  switch (op) {
    case '>=':
      return [{ op: '>=', version: lower }];
    case '>':
      return n === 3 ? [{ op: '>', version: lower }] : [{ op: '>=', version: n === 1 ? v(a + 1) : v(a, b + 1) }];
    case '<=':
      return n === 3 ? [{ op: '<=', version: lower }] : [{ op: '<', version: n === 1 ? v(a + 1) : v(a, b + 1) }];
    case '<':
      return [{ op: '<', version: lower }];
    case '^': {
      const upper = a > 0 || n === 1 ? v(a + 1) : b > 0 || n === 2 ? v(0, b + 1) : v(0, 0, c + 1);
      return [
        { op: '>=', version: lower },
        { op: '<', version: upper },
      ];
    }
    case '~':
      return [
        { op: '>=', version: lower },
        { op: '<', version: n === 1 ? v(a + 1) : v(a, b + 1) },
      ];
    default:
      if (n === 3) return [{ op: '=', version: lower }];
      return [
        { op: '>=', version: lower },
        { op: '<', version: n === 1 ? v(a + 1) : v(a, b + 1) },
      ];
  }
}

function test(version: string, c: Cmp): boolean {
  const d = compareSemver(version, c.version);
  switch (c.op) {
    case '>=':
      return d >= 0;
    case '>':
      return d > 0;
    case '<=':
      return d <= 0;
    case '<':
      return d < 0;
    default:
      return d === 0;
  }
}

/** Minimal semver range matcher (`^ ~ >= > <= < =`, x-ranges, hyphen ranges, `||`) — core-api has no semver dependency. */
export function satisfiesRange(version: string, range: string): boolean {
  if (!isSemver(version)) return false;
  return range.split('||').some((alt) => {
    const hyphen = alt.trim().split(/\s+-\s+/);
    const tokens = hyphen.length === 2 ? [`>=${hyphen[0]!.trim()}`, `<=${hyphen[1]!.trim()}`] : alt.trim().split(/\s+/);
    const all: Cmp[] = [];
    for (const t of tokens) {
      const cs = comparators(t);
      if (!cs) return false;
      all.push(...cs);
    }
    return all.every((c) => test(version, c));
  });
}
