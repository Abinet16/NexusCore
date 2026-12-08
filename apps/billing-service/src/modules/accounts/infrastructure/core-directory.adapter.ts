/**
 * core-api internal API reads billing needs on user requests (API-CONTRACTS §8): organization summary
 * (lazy account provisioning) and usage gauges (downgrade validation, usage view). Signed with scope
 * `organizations:read`; core unreachable → 503 DEPENDENCY_UNAVAILABLE from the client (fail closed).
 */
import { Inject, Injectable } from '@nestjs/common';
import { INTERNAL_SCOPES, type InternalOrganizationSummary, type UsageGaugesResponse } from '@nexuscore/contracts';
import { AppException, InternalCallError, type InternalHttpClient } from '@nexuscore/service-kit';

import { CORE_INTERNAL_CLIENT } from '../../../internal/internal.module.js';

const unavailable = (cause: unknown) =>
  new AppException('DEPENDENCY_UNAVAILABLE', 'A required service is temporarily unavailable.', {
    meta: { dependency: 'core-api' },
    cause,
  });

@Injectable()
export class CoreDirectoryAdapter {
  constructor(@Inject(CORE_INTERNAL_CLIENT) private readonly core: InternalHttpClient) {}

  async organization(organizationId: string): Promise<InternalOrganizationSummary> {
    try {
      return await this.core.get<InternalOrganizationSummary>(`/organizations/${organizationId}`, [
        INTERNAL_SCOPES.ORGANIZATIONS_READ,
      ]);
    } catch (error) {
      if (error instanceof InternalCallError && error.status === 404)
        throw new AppException('ORGANIZATION_NOT_FOUND', 'Organization not found.');
      if (error instanceof InternalCallError) throw unavailable(error);
      throw error;
    }
  }

  async usageGauges(organizationId: string): Promise<Record<string, number>> {
    try {
      const res = await this.core.get<UsageGaugesResponse>(`/organizations/${organizationId}/usage-gauges`, [
        INTERNAL_SCOPES.ORGANIZATIONS_READ,
      ]);
      return res.gauges;
    } catch (error) {
      if (error instanceof InternalCallError) throw unavailable(error);
      throw error;
    }
  }
}
