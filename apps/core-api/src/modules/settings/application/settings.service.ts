/**
 * SettingsService (P7-2): effective values (registry default overlaid by stored rows), validated partial
 * updates, and an audit entry per change (key names + redacted values; sensitive values never recorded).
 * Unknown keys / invalid values → 400 VALIDATION_FAILED. No caching: reads are single indexed queries.
 */
import { Injectable } from '@nestjs/common';
import {
  getSettingDefinition,
  listSettingDefinitions,
  resolveEffectiveSettings,
  type SettingScope,
  type SettingsMap,
  validateSettingsPatch,
} from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import { TwoFactorPolicyService } from '../../auth/application/two-factor-policy.service.js';
import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { SettingsRepository } from '../infrastructure/settings.repository.js';

const REDACTED = '[redacted]';

@Injectable()
export class SettingsService {
  constructor(
    private readonly transactions: TransactionHost,
    private readonly repository: SettingsRepository,
    private readonly audit: AuditService,
    private readonly authz: AuthorizationService,
    private readonly twoFactor: TwoFactorPolicyService,
  ) {}

  /** Org settings; sensitive keys only for holders of `settings.manage`. */
  async getOrg(tenant: RequestTenant): Promise<SettingsMap> {
    const stored = await this.repository.orgValues(tenant.organizationId);
    return resolveEffectiveSettings('organization', stored, {
      includeSensitive: (await this.authz.can(tenant, 'settings.manage')).allowed,
    });
  }

  async updateOrg(tenant: RequestTenant, body: Record<string, unknown>): Promise<SettingsMap> {
    const patch = this.validate('organization', body);
    // lock-out guard (P11-4): an owner must hold 2FA before requiring it for everyone
    if (patch.set['security.require_2fa'] === true && !(await this.twoFactor.hasTwoFactor(tenant.userId)))
      throw new AppException(
        'BUSINESS_RULE_VIOLATION',
        'Enable two-factor authentication on your own account before requiring it for the organization.',
        { meta: { rule: 'TWO_FACTOR_REQUIRED_FOR_ACTOR' } },
      );
    await this.transactions.run(async (tx) => {
      const before = await this.repository.orgValues(tenant.organizationId, tx);
      await this.repository.applyOrg(tx, tenant.organizationId, tenant.userId, patch);
      await this.audit.record(tx, {
        organizationId: tenant.organizationId,
        actor: { type: 'USER', userId: tenant.userId, membershipId: tenant.membershipId },
        action: 'settings.organization_updated',
        resource: { type: 'organization', id: tenant.organizationId },
        metadata: this.changeMetadata('organization', before, patch),
      });
    });
    return this.getOrg(tenant);
  }

  async getUser(principal: AuthPrincipal): Promise<SettingsMap> {
    return resolveEffectiveSettings('user', await this.repository.userValues(principal.userId), {
      includeSensitive: true,
    });
  }

  async updateUser(principal: AuthPrincipal, body: Record<string, unknown>): Promise<SettingsMap> {
    const patch = this.validate('user', body);
    await this.transactions.run(async (tx) => {
      const before = await this.repository.userValues(principal.userId, tx);
      await this.repository.applyUser(tx, principal.userId, patch);
      await this.audit.record(tx, {
        organizationId: null,
        actor: { type: 'USER', userId: principal.userId },
        action: 'settings.user_updated',
        resource: { type: 'user', id: principal.userId },
        metadata: this.changeMetadata('user', before, patch),
      });
    });
    return this.getUser(principal);
  }

  /** `canManage`: platform admins also see sensitive values; support does not. */
  async getPlatform(canManage: boolean): Promise<SettingsMap> {
    return resolveEffectiveSettings('platform', await this.repository.platformValues(), {
      includeSensitive: canManage,
    });
  }

  async updatePlatform(actor: AuthPrincipal, body: Record<string, unknown>): Promise<SettingsMap> {
    const patch = this.validate('platform', body);
    await this.transactions.run(async (tx) => {
      const before = await this.repository.platformValues(tx);
      await this.repository.applyPlatform(tx, actor.userId, patch);
      await this.audit.record(tx, {
        organizationId: null,
        actor: { type: 'PLATFORM_ADMIN', userId: actor.userId },
        action: 'settings.platform_updated',
        resource: { type: 'platform_settings', id: 'platform' },
        metadata: this.changeMetadata('platform', before, patch),
      });
    });
    return this.getPlatform(true);
  }

  private validate(scope: SettingScope, body: Record<string, unknown>) {
    const patch = validateSettingsPatch(scope, body);
    if (patch.issues.length) {
      throw new AppException('VALIDATION_FAILED', 'One or more settings are invalid.', {
        details: patch.issues.map((i) => ({ field: i.field, code: i.code, message: i.message })),
      });
    }
    return patch;
  }

  private changeMetadata(
    scope: SettingScope,
    before: ReadonlyMap<string, unknown>,
    patch: { set: Record<string, unknown>; reset: string[] },
  ) {
    const redact = (key: string, v: unknown): unknown => (getSettingDefinition(scope, key)?.sensitive ? REDACTED : v);
    const defaults = new Map(listSettingDefinitions(scope).map((d) => [d.key, d.default]));
    const keys = [...Object.keys(patch.set), ...patch.reset];
    return {
      keys,
      before: Object.fromEntries(keys.map((k) => [k, redact(k, before.get(k) ?? defaults.get(k))])),
      after: Object.fromEntries([
        ...Object.entries(patch.set).map(([k, v]) => [k, redact(k, v)]),
        ...patch.reset.map((k) => [k, redact(k, defaults.get(k))]),
      ]),
    };
  }
}
