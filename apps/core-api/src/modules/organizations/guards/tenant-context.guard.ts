/**
 * TenantContextGuard (MULTI-TENANCY §3, ADR-0003) — runs after SessionGuard on every route with an
 * `:orgId` path parameter (the ONLY source of organization context):
 *   orgId not a UUID / org missing / DELETED → 404 ORGANIZATION_NOT_FOUND
 *   no ACTIVE membership (re-read on every request) → 403 NOT_A_MEMBER (audited, outcome DENIED)
 *   org SUSPENDED and route not @AllowSuspendedOrg → 403 ORGANIZATION_SUSPENDED
 *   org requires 2FA (`security.require_2fa`), member has none, route not @AllowWithoutTwoFactor → 403 TWO_FACTOR_REQUIRED
 * On success `req.tenant` (TenantContext) is set and the CLS store is enriched for logs/audit.
 */
import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Logger } from '@nexuscore/observability';
import { AppException, LOGGER, RequestContext } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import { TwoFactorPolicyService } from '../../auth/application/two-factor-policy.service.js';
import type { AppRequest } from '../../auth/auth.types.js';
import { ALLOW_WITHOUT_TWO_FACTOR_KEY } from '../../auth/decorators.js';
import { ALLOW_SUSPENDED_ORG_KEY } from '../../authorization/decorators.js';
import { OrganizationsRepository } from '../infrastructure/organizations.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const TENANT_ROUTE_PARAM = 'orgId';

const notFound = () => new AppException('ORGANIZATION_NOT_FOUND', 'Organization not found.');

@Injectable()
export class TenantContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly organizations: OrganizationsRepository,
    private readonly transactions: TransactionHost,
    private readonly audit: AuditService,
    private readonly twoFactor: TwoFactorPolicyService,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AppRequest>();
    const orgId = (req.params as Record<string, string | undefined> | undefined)?.[TENANT_ROUTE_PARAM];
    if (orgId === undefined) return true;
    const principal = req.principal;
    if (!principal) throw new AppException('UNAUTHENTICATED', 'Authentication is required.');
    if (!UUID.test(orgId)) throw notFound();

    const access = await this.organizations.findTenantAccess(orgId.toLowerCase(), principal.userId);
    if (!access || access.status === 'DELETED') throw notFound();

    if (!access.membership || access.membership.status !== 'ACTIVE') {
      await this.recordDenial(access.id, principal.userId, access.membership?.id ?? null, req);
      throw new AppException('NOT_A_MEMBER', 'You are not a member of this organization.');
    }
    if (
      access.status === 'SUSPENDED' &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_SUSPENDED_ORG_KEY, [context.getHandler(), context.getClass()])
    )
      throw new AppException('ORGANIZATION_SUSPENDED', 'This organization is suspended.');
    if (
      access.requireTwoFactor &&
      !this.reflector.getAllAndOverride<boolean>(ALLOW_WITHOUT_TWO_FACTOR_KEY, [
        context.getHandler(),
        context.getClass(),
      ])
    )
      await this.twoFactor.assertOrganizationCompliant(principal.userId);

    req.tenant = {
      organizationId: access.id,
      membershipId: access.membership.id,
      userId: principal.userId,
      authzVersion: access.authzVersion,
      entitlementsVersion: access.entitlementsVersion,
      organizationStatus: access.status,
    };
    RequestContext.set('organizationId', access.id);
    RequestContext.set('membershipId', access.membership.id);
    return true;
  }

  private async recordDenial(organizationId: string, userId: string, membershipId: string | null, req: AppRequest) {
    try {
      await this.transactions.run((tx) =>
        this.audit.record(tx, {
          organizationId,
          actor: { type: 'USER', userId, membershipId },
          action: 'organization.access_denied',
          outcome: 'DENIED',
          resource: { type: 'organization', id: organizationId },
          metadata: { reason: 'NOT_A_MEMBER', method: req.method, route: req.route?.path ?? null },
        }),
      );
    } catch (error) {
      this.logger.error({ err: error, organizationId }, 'failed to audit tenant access denial');
    }
  }
}
