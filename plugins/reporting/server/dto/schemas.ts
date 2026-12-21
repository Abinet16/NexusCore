import { z } from 'zod';

import { MAX_DAYS, REPORT_KINDS } from '../../shared/constants.js';

const days = z.coerce.number().int().min(1).max(MAX_DAYS);

export const overviewQuerySchema = z.object({ days: days.optional() }).strict();
export type OverviewQuery = z.infer<typeof overviewQuerySchema>;

export const exportQuerySchema = z.object({ kind: z.enum(REPORT_KINDS), days: days.default(30) }).strict();
export type ExportQuery = z.infer<typeof exportQuerySchema>;

export const createReportSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    kind: z.enum(REPORT_KINDS),
    rangeDays: z.number().int().min(1).max(MAX_DAYS),
  })
  .strict();
export type CreateReportInput = z.infer<typeof createReportSchema>;
