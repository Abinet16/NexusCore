/** Constants shared by manifest, server and web (dependency-free so the web bundle does not pull in the manifest validator). */
export const MODULE_KEY = 'reporting-analytics';

export const RA_PERMISSIONS = {
  DASHBOARDS_READ: 'reporting-analytics.dashboards.read',
  DASHBOARDS_MANAGE: 'reporting-analytics.dashboards.manage',
  EXPORTS_CREATE: 'reporting-analytics.exports.create',
} as const;

/** Core catalog feature that gates the advanced features (billing seed; not re-declared by this module). */
export const FLAG_ADVANCED_REPORTING = 'flag.advanced_reporting';

/** Longest window available with the module entitlement alone; longer windows and CSV export need `flag.advanced_reporting`. */
export const BASIC_MAX_DAYS = 30;
/** Longest window of any report. */
export const MAX_DAYS = 365;

export const REPORT_KINDS = ['activity', 'members', 'usage'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const WEEK_STARTS = ['monday', 'sunday'] as const;
