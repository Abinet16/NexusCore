/**
 * Two-factor enforcement (P11-4, AUTHORIZATION §3.4): the state is read live from `users.two_factor_enabled`
 * (never from the session cache) so enabling / disabling takes effect on every session at once.
 *   * platform roles (PLATFORM_SUPPORT, PLATFORM_ADMIN) → `/api/v1/admin/*` answers 403 TWO_FACTOR_REQUIRED
 *     (meta.reason = platform_role) until the account has a verified TOTP secret;
 *   * organizations with `security.require_2fa` → tenant routes answer 403 TWO_FACTOR_REQUIRED
 *     (meta.reason = organization) except routes marked `@AllowWithoutTwoFactor()`.
 */
import { Injectable } from '@nestjs/common';
import { AppException } from '@nexuscore/service-kit';

import { TwoFactorRepository } from '../infrastructure/two-factor.repository.js';

@Injectable()
export class TwoFactorPolicyService {
  constructor(private readonly repository: TwoFactorRepository) {}

  hasTwoFactor(userId: string): Promise<boolean> {
    return this.repository.isEnabled(userId);
  }

  async assertPlatformRoleCompliant(userId: string): Promise<void> {
    if (await this.repository.isEnabled(userId)) return;
    throw new AppException(
      'TWO_FACTOR_REQUIRED',
      'Two-factor authentication must be enabled on your account to use platform administration.',
      { meta: { reason: 'platform_role' } },
    );
  }

  async assertOrganizationCompliant(userId: string): Promise<void> {
    if (await this.repository.isEnabled(userId)) return;
    throw new AppException(
      'TWO_FACTOR_REQUIRED',
      'This organization requires two-factor authentication. Enable it on your account to continue.',
      { meta: { reason: 'organization' } },
    );
  }
}
