/** Pure rules of the reporting module (no I/O): ranges, series shaping, usage rows, CSV. */
import { BASIC_MAX_DAYS, MAX_DAYS, REPORT_KINDS, type ReportKind } from '../../shared/constants.js';
import type { DailyCount, MemberGrowthPoint, UsageRow } from '../../shared/types.js';

const DAY_MS = 86_400_000;

export const isReportKind = (v: unknown): v is ReportKind => (REPORT_KINDS as readonly unknown[]).includes(v);

/** Windows over 30 days are an advanced-reporting feature. */
export const needsAdvanced = (days: number): boolean => days > BASIC_MAX_DAYS;

/** Window of the last `days` UTC days including today: `[start of (today - days + 1), start of tomorrow)`. */
export function resolveRange(days: number, now: Date): { from: Date; to: Date; days: number } {
  const d = Math.min(Math.max(Math.trunc(days), 1), MAX_DAYS);
  const startOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const to = new Date(startOfToday + DAY_MS);
  return { from: new Date(+to - d * DAY_MS), to, days: d };
}

/** The configured default window; a plan without advanced reporting is clamped to the basic maximum. */
export function defaultDays(config: Readonly<Record<string, unknown>>, advanced: boolean): number {
  const raw = Number(config.defaultDateRangeDays);
  const days = Number.isInteger(raw) && raw >= 1 && raw <= MAX_DAYS ? raw : BASIC_MAX_DAYS;
  return advanced ? days : Math.min(days, BASIC_MAX_DAYS);
}

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** One entry per UTC day of the range (zero where the source had no rows), oldest first. */
export function fillDays(range: { from: Date; to: Date }, counts: readonly DailyCount[]): DailyCount[] {
  const byDate = new Map(counts.map((c) => [c.date, c.count]));
  const out: DailyCount[] = [];
  for (let t = +range.from; t < +range.to; t += DAY_MS) {
    const date = isoDay(t);
    out.push({ date, count: byDate.get(date) ?? 0 });
  }
  return out;
}

/** Headcount at the end of each day = today's headcount minus the joins of the days after it. */
export function growthSeries(currentTotal: number, joinedPerDay: readonly DailyCount[]): MemberGrowthPoint[] {
  const out: MemberGrowthPoint[] = [];
  let laterJoins = 0;
  for (let i = joinedPerDay.length - 1; i >= 0; i--) {
    const day = joinedPerDay[i]!;
    out.unshift({ date: day.date, joined: day.count, total: Math.max(0, currentTotal - laterJoins) });
    laterJoins += day.count;
  }
  return out;
}

const USAGE_NAMES: Readonly<Record<string, string>> = {
  'limit.members': 'Members',
  'limit.projects': 'Projects',
  'limit.storage_mb': 'Storage (MB)',
  'limit.installed_modules': 'Installed modules',
  'meter.api_requests': 'API requests',
};

const titleOf = (key: string) =>
  USAGE_NAMES[key] ??
  key
    .replace(/^(limit|meter)\./, '')
    .replace(/_/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());

/** Usage rows for the enabled limit/metered features of the plan snapshot. */
export function usageRows(
  snapshot: Readonly<Record<string, { enabled: boolean; limit: number | null; used?: number }>>,
): UsageRow[] {
  return Object.entries(snapshot)
    .filter(([key, f]) => (key.startsWith('limit.') || key.startsWith('meter.')) && f.enabled)
    .map(([key, f]): UsageRow => {
      const used = f.used ?? null;
      return {
        key,
        name: titleOf(key),
        limit: f.limit,
        used,
        percent: f.limit && used !== null ? Math.round((used / f.limit) * 100) : null,
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));
}

// ---- CSV ---------------------------------------------------------------------------------------

export const CSV_MAX_ROWS = 5_000;
export const CSV_MAX_BYTES = 1_000_000;

/** RFC 4180 quoting plus neutralisation of spreadsheet formulas (`= + - @` and control prefixes). */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s) && typeof value === 'string') s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface CsvRow {
  section: string;
  label: string;
  value: number | null;
  limit?: number | null;
}

/** `section,label,value,limit` table; refuses to build more than {@link CSV_MAX_ROWS} rows / {@link CSV_MAX_BYTES} bytes. */
export function buildCsv(rows: readonly CsvRow[]): string | null {
  if (rows.length > CSV_MAX_ROWS) return null;
  const lines = [
    'section,label,value,limit',
    ...rows.map((r) => [r.section, r.label, r.value, r.limit ?? null].map(csvCell).join(',')),
  ];
  const text = `${lines.join('\r\n')}\r\n`;
  return Buffer.byteLength(text) > CSV_MAX_BYTES ? null : text;
}
