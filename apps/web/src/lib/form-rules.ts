/**
 * Ant Design form rules backed by the shared Zod schemas from `@nexuscore/contracts` (single source of
 * truth for validation: the same schema validates the request on the server).
 */
import type { FormRule } from 'antd';
import type { z } from 'zod';

/** First issue of `schema` for `value`, prefixed with the field label ("Email must be …"). */
export function zodIssue(schema: z.ZodType, value: unknown, label: string): string | null {
  const result = schema.safeParse(value);
  if (result.success) return null;
  const message = result.error.issues[0]?.message ?? 'is invalid';
  return `${label} ${message}`;
}

/** Ant Design rule validating a single field with a Zod schema (`optional`: empty input is valid). */
export function zodRule(schema: z.ZodType, label: string, options: { optional?: boolean } = {}): FormRule {
  return {
    validator: async (_rule, value: unknown) => {
      if (options.optional && (value === undefined || value === null || value === '')) return;
      const issue = zodIssue(schema, value ?? '', label);
      if (issue) throw new Error(issue);
    },
  };
}
