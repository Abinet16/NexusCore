/**
 * Platform billing settings (`billing.billing_settings`, BILLING §1.6, §3, §7) with code defaults
 * (`BILLING_SETTING_DEFAULTS`): grace 7 d, suspension 30 d, fallback / default plan `free`, …
 * Invalid stored values fall back to the default (never break the lifecycle on a bad admin edit).
 */
import { Inject, Injectable } from '@nestjs/common';
import { BILLING_SETTING_DEFAULTS } from '@nexuscore/contracts';

import type { BillingDbTransaction } from '../../../domain/billing-event-handler.js';
import { BILLING_DB, type BillingDbClient } from '../../../domain/tokens.js';

export interface BillingSettings {
  gracePeriodDays: number;
  suspensionDays: number;
  fallbackPlanKey: string;
  defaultPlanKey: string;
  trialReminderDays: number;
  /** Platform tax rate in basis points (`billing.tax_rate_bps`, default 0). */
  taxRateBps: number;
  /** Days from issue to due (`billing.payment_terms_days`, default 0). */
  paymentTermsDays: number;
}

const KEYS = [
  'billing.grace_period_days',
  'billing.suspension_days',
  'billing.fallback_plan_key',
  'billing.default_plan_key',
  'billing.trial_reminder_days',
  'billing.tax_rate_bps',
  'billing.payment_terms_days',
] as const;

const days = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 3650 ? value : fallback;
const bps = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 10_000 ? value : fallback;
const key = (value: unknown, fallback: string) =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(value) ? value : fallback;

@Injectable()
export class BillingSettingsRepository {
  constructor(@Inject(BILLING_DB) private readonly db: BillingDbClient) {}

  async read(tx?: BillingDbTransaction): Promise<BillingSettings> {
    const rows = await (tx ?? this.db).billingSetting.findMany({ where: { key: { in: [...KEYS] } } });
    const value = (k: (typeof KEYS)[number]) => rows.find((r) => r.key === k)?.value;
    const d = BILLING_SETTING_DEFAULTS;
    return {
      gracePeriodDays: days(value('billing.grace_period_days'), d['billing.grace_period_days']),
      suspensionDays: days(value('billing.suspension_days'), d['billing.suspension_days']),
      fallbackPlanKey: key(value('billing.fallback_plan_key'), d['billing.fallback_plan_key']),
      defaultPlanKey: key(value('billing.default_plan_key'), d['billing.default_plan_key']),
      trialReminderDays: days(value('billing.trial_reminder_days'), d['billing.trial_reminder_days']),
      taxRateBps: bps(value('billing.tax_rate_bps'), d['billing.tax_rate_bps']),
      paymentTermsDays: days(value('billing.payment_terms_days'), d['billing.payment_terms_days']),
    };
  }
}
