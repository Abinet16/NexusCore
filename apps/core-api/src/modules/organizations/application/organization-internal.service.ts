/**
 * core-api internal API use cases (API-CONTRACTS §8, AUTHORIZATION §10) for billing-service and the worker:
 *   * resolvePrincipal — validates a Better Auth session from the forwarded Cookie header, checks the org
 *     and ACTIVE membership and returns the compiled permission set + versions (billing caches it keyed by
 *     `authz:ver` / `user:ver`, so changes here are effective on billing's next request),
 *   * organization summary, usage gauges, billing contacts (members holding `billing.manage`).
 */
import { Injectable } from '@nestjs/common';
import {
  type BillingContactsResponse,
  CORE_FEATURES,
  type InternalOrganizationSummary,
  type OrganizationStatus,
  type ResolvePrincipalRequest,
  type ResolvePrincipalResponse,
  type UsageGaugesResponse,
} from '@nexuscore/contracts';
import { AppException, evaluatePermission, hashSessionToken } from '@nexuscore/service-kit';

import { IdentityService } from '../../auth/application/identity.service.js';
import { TwoFactorPolicyService } from '../../auth/application/two-factor-policy.service.js';
import { SessionRevocationService } from '../../auth/application/session-revocation.service.js';
import { toApiPlatformRole } from '../../auth/auth.types.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { compilePermissionSet, hasOwnerRole, isOrgScope } from '../../authorization/domain/permission-set.js';
import { AuthorizationRepository } from '../../authorization/infrastructure/authorization.repository.js';
import { OrganizationInternalRepository } from '../infrastructure/organization-internal.repository.js';
import { OrganizationsRepository } from '../infrastructure/organizations.repository.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new AppException('NOT_FOUND', 'Organization not found.');
const lower = <T extends string>(v: T) => v.toLowerCase() as Lowercase<T>;

@Injectable()
export class OrganizationInternalService {
  constructor(
    private readonly identity: IdentityService,
    private readonly twoFactor: TwoFactorPolicyService,
    private readonly revocation: SessionRevocationService,
    private readonly organizations: OrganizationsRepository,
    private readonly internal: OrganizationInternalRepository,
    private readonly authz: AuthorizationService,
    private readonly authzRows: AuthorizationRepository,
  ) {}

  async resolvePrincipal(input: ResolvePrincipalRequest): Promise<ResolvePrincipalResponse> {
    const resolved = await this.identity.resolveSession({ cookie: input.cookieHeader });
    if (!resolved || resolved.user.disabledAt) return { authenticated: false };
    const { session, user } = resolved;
    const platformRole = ['USER', 'PLATFORM_SUPPORT', 'PLATFORM_ADMIN'].includes(String(user.platformRole))
      ? toApiPlatformRole(user.platformRole as 'USER')
      : 'user';
    const base = {
      authenticated: true as const,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        emailVerified: user.emailVerified,
        platformRole,
        twoFactorEnabled: await this.twoFactor.hasTwoFactor(user.id),
      },
      sessionTokenHash: hashSessionToken(session.token),
      userVersion: await this.revocation.userVersion(user.id),
    };
    if (input.organizationId === undefined) return base;
    if (!UUID.test(input.organizationId)) return { ...base, organization: null };

    const access = await this.organizations.findTenantAccess(input.organizationId.toLowerCase(), user.id);
    if (!access || access.status === 'DELETED') return { ...base, organization: null };
    const organization = {
      id: access.id,
      status: lower(access.status) as OrganizationStatus,
      authzVersion: access.authzVersion,
      requireTwoFactor: access.requireTwoFactor,
    };
    if (!access.membership || access.membership.status !== 'ACTIVE')
      return { ...base, organization: { ...organization, membership: null, permissions: null } };

    const subject = {
      organizationId: access.id,
      membershipId: access.membership.id,
      authzVersion: access.authzVersion,
    };
    const [permissions, rows] = await Promise.all([
      this.authz.permissionSet(subject),
      this.authzRows.loadMembershipRows(subject, subject.membershipId),
    ]);
    return {
      ...base,
      organization: {
        ...organization,
        membership: {
          id: access.membership.id,
          status: 'active',
          roleKeys: rows.assignments
            .filter((a) => isOrgScope(access.id, a.scopeType, a.scopeId))
            .map((a) => a.role.key),
          isOwner: hasOwnerRole(access.id, rows),
        },
        permissions,
      },
    };
  }

  async summary(organizationId: string): Promise<InternalOrganizationSummary> {
    const org = UUID.test(organizationId) ? await this.internal.summary(organizationId.toLowerCase()) : null;
    if (!org) throw notFound();
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      status: lower(org.status) as OrganizationStatus,
      createdAt: org.createdAt.toISOString(),
    };
  }

  async usageGauges(organizationId: string): Promise<UsageGaugesResponse> {
    const org = await this.summary(organizationId);
    const gauges = await this.internal.gauges(org.id);
    return {
      organizationId: org.id,
      measuredAt: new Date().toISOString(),
      gauges: {
        [CORE_FEATURES.LIMIT_MEMBERS]: gauges.members,
        [CORE_FEATURES.LIMIT_INSTALLED_MODULES]: gauges.installedModules,
      },
    };
  }

  /** ACTIVE, non-disabled members whose effective permissions include `billing.manage` (owners included). */
  async billingContacts(organizationId: string): Promise<BillingContactsResponse> {
    const org = UUID.test(organizationId) ? await this.internal.summary(organizationId.toLowerCase()) : null;
    if (!org) throw notFound();
    const subject = { organizationId: org.id, membershipId: '', authzVersion: org.authzVersion };
    const [catalog, members] = await Promise.all([
      this.authz.catalog(subject),
      this.authzRows.loadActiveMembers({ organizationId: org.id }),
    ]);
    const contacts = members
      .filter(
        (m) => evaluatePermission(compilePermissionSet(org.id, m.rows, catalog), org.id, 'billing.manage').allowed,
      )
      .map((m) => ({ userId: m.user.id, email: m.user.email, name: m.user.name }));
    return { organizationId: org.id, contacts };
  }
}
