/** Wire shapes of the module's HTTP API (`/api/v1/orgs/:orgId/m/reporting-analytics/**`), shared by server and web. */
import type { ReportKind } from './constants.js';

export interface DailyCount {
  /** UTC day, `YYYY-MM-DD`. */
  date: string;
  count: number;
}

export interface MemberGrowthPoint {
  date: string;
  joined: number;
  /** Members at the end of that day (derived from today's headcount minus later joins). */
  total: number;
}

export interface UsageRow {
  key: string;
  name: string;
  /** Plan limit; `null` = unlimited. */
  limit: number | null;
  used: number | null;
  /** `used / limit` in percent (rounded), `null` when unlimited or unknown. */
  percent: number | null;
}

export interface OverviewView {
  range: { from: string; to: string; days: number };
  /** The org's plan includes `flag.advanced_reporting` (ranges over 30 days, CSV export, saved reports over 30 days). */
  advanced: boolean;
  members: { total: number; active: number; suspended: number; growth: MemberGrowthPoint[] };
  activity: { total: number; byDay: DailyCount[]; byAction: { action: string; count: number }[] };
  usage: UsageRow[];
}

export interface SavedReportView {
  id: string;
  name: string;
  kind: ReportKind;
  rangeDays: number;
  createdById: string;
  createdAt: string;
}
