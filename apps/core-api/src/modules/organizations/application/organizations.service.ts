/**
 * OrganizationsService (P3-5).
 *
 * create: ONE `core` transaction (DATABASE §10 "Create organization") — organization + ACTIVE owner
 * membership + `owner` role assignment + audit row + outbox `organization.created` (→ billing provisions
 * the billing account and default plan, ADR-0015). Default organization settings come from the settings
 * registry at read time (P7-2), so nothing is stored for them here.
 */
import { Injectable } from '@nestjs/common';
import {
  EVENT_TYPES,
  type CreateOrganizationRequest,
  type MyOrganization,
  type Organization,
  type OrganizationContext,
  type OrganizationCreatedEvent,
  type OrganizationStatus,
  type OrganizationUpdatedEvent,
  SYSTEM_ROLES,
  type UpdateOrganizationRequest,
} from '@nexuscore/contracts';
import { AppException, writeOutboxEvent } from '@nexuscore/service-kit';

import { TransactionHost } from '../../../database/transaction-host.js';
import { AuditService } from '../../audit-logs/application/audit.service.js';
import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { AuthorizationService } from '../../authorization/application/authorization.service.js';
import { AuthzVersionPublisher } from '../../authorization/application/authz-version.publisher.js';
import { isOrgScope } from '../../authorization/domain/permission-set.js';
import { AuthorizationRepository } from '../../authorization/infrastructure/authorization.repository.js';
import { EntitlementsClient } from '../../entitlements/application/entitlements.client.js';
import { ModuleNavigationService } from '../../module-host/application/module-navigation.service.js';
import { candidateSlug } from '../domain/slug.js';
import { MembershipsRepository } from '../infrastructure/memberships.repository.js';
import { type OrganizationRow, OrganizationsRepository } from '../infrastructure/organizations.repository.js';
import { SystemRolesRepository } from '../infrastructure/roles.repository.js';

const SLUG_ATTEMPTS = 5;

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002';

export function toOrganization(row: OrganizationRow): Organization {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    logoUrl: row.logoUrl,
    status: row.status.toLowerCase() as OrganizationStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const slugTaken = () =>
  new AppException('CONFLICT', 'This organization URL is already taken.', { meta: { field: 'slug' } });

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly transactions: TransactionHost,
    private readonly organizations: OrganizationsRepository,
    private readonly memberships: MembershipsRepository,
    private readonly systemRoles: SystemRolesRepository,
    private readonly audit: AuditService,
    private readonly authzVersions: AuthzVersionPublisher,
    private readonly authz: AuthorizationService,
    private readonly authzRows: AuthorizationRepository,
    private readonly entitlements: EntitlementsClient,
    private readonly moduleNav: ModuleNavigationService,
  ) {}

  /**
   * GET /orgs/:orgId/context (P4-7, permissions part): organization, the caller's membership + org-wide
   * roles, effective org-wide permissions and resource-scoped grants for UI gating only (the API stays
   * authoritative). Entitlements / subscription come from the EntitlementsClient (P5-3; degraded → last-known-good,
   * null when billing is down and nothing is cached); modules / navigation (ACTIVE modules, permission/feature filtered) come from ModuleNavigationService.
   */
  async context(tenant: RequestTenant): Promise<OrganizationContext> {
    const [org, set, rows, ent] = await Promise.all([
      this.organizations.findById(tenant.organizationId),
      this.authz.permissionSet(tenant),
      this.authzRows.loadMembershipRows(tenant, tenant.membershipId),
      // reads are never blocked by billing: last-known-good when billing is down, null when nothing is known
      this.entitlements.resolve(tenant.organizationId, { mode: 'read', mirrorVersion: tenant.entitlementsVersion }),
    ]);
    if (!org) throw new AppException('ORGANIZATION_NOT_FOUND', 'Organization not found.');
    const permissions = await this.authz.effectivePermissions(tenant);
    const nav = await this.moduleNav.compose(tenant.organizationId, permissions, ent?.response.snapshot ?? null);
    const denied = new Set(set.scopedDenies.map((t) => t.join('\u0000')));
    return {
      organization: {
        id: org.id,
        name: org.name,
        slug: org.slug,
        logoUrl: org.logoUrl,
        status: org.status.toLowerCase() as OrganizationStatus,
      },
      membership: {
        id: tenant.membershipId,
        status: 'active',
        roles: rows.assignments
          .filter((a) => isOrgScope(tenant.organizationId, a.scopeType, a.scopeId))
          .map((a) => ({ id: a.role.id, key: a.role.key, name: a.role.name, isSystem: a.role.isSystem })),
      },
      permissions: permissions as OrganizationContext['permissions'],
      scopedPermissions: set.scopedGrants
        .filter((t) => !denied.has(t.join('\u0000')))
        .map(([permission, type, id]) => ({ permission, scope: { type, id } })),
      entitlements: ent?.response.snapshot ?? null,
      subscription: ent?.response.subscription ?? null,
      modules: nav.modules,
      navigation: nav.navigation,
      entitlementsDegraded: ent === null || ent.degraded,
    };
  }

  async create(principal: AuthPrincipal, input: CreateOrganizationRequest): Promise<Organization> {
    const ownerRoleId = await this.systemRoles.findIdByKey(SYSTEM_ROLES.OWNER);
    if (!ownerRoleId) throw new AppException('INTERNAL_ERROR', 'System roles are not seeded.');

    for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt++) {
      const slug = input.slug ?? candidateSlug(input.name, attempt);
      try {
        const created = await this.transactions.run(async (tx) => {
          const org = await this.organizations.create(tx, { name: input.name, slug, createdById: principal.userId });
          const membership = await this.memberships.createWithRole(
            { organizationId: org.id },
            { userId: principal.userId, roleId: ownerRoleId, assignedById: null },
            tx,
          );
          await this.audit.record(tx, {
            organizationId: org.id,
            actor: { type: 'USER', userId: principal.userId, membershipId: membership.id },
            action: 'organization.created',
            resource: { type: 'organization', id: org.id },
            metadata: { after: { name: org.name, slug: org.slug }, ownerMembershipId: membership.id },
          });
          await writeOutboxEvent<OrganizationCreatedEvent['type'], OrganizationCreatedEvent['payload']>(tx, {
            source: 'core-api',
            type: EVENT_TYPES.ORGANIZATION_CREATED,
            aggregateType: 'organization',
            aggregateId: org.id,
            organizationId: org.id,
            payload: {
              organizationId: org.id,
              name: org.name,
              slug: org.slug,
              ownerUserId: principal.userId,
              ownerEmail: principal.email,
            },
          });
          return org;
        });
        await this.authzVersions.publish(created.id, created.authzVersion);
        return toOrganization(created);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        if (input.slug) throw slugTaken();
      }
    }
    throw slugTaken();
  }

  async get(tenant: RequestTenant): Promise<Organization> {
    const org = await this.organizations.findById(tenant.organizationId);
    if (!org) throw new AppException('ORGANIZATION_NOT_FOUND', 'Organization not found.');
    return toOrganization(org);
  }

  async update(
    tenant: RequestTenant,
    principal: AuthPrincipal,
    input: UpdateOrganizationRequest,
  ): Promise<Organization> {
    try {
      const updated = await this.transactions.run(async (tx) => {
        const before = await this.organizations.findById(tenant.organizationId, tx);
        if (!before) throw new AppException('ORGANIZATION_NOT_FOUND', 'Organization not found.');
        const after = await this.organizations.update(tx, tenant.organizationId, {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.slug !== undefined ? { slug: input.slug } : {}),
          ...(input.logoUrl !== undefined ? { logoUrl: input.logoUrl } : {}),
        });
        const pick = (o: OrganizationRow) => ({ name: o.name, slug: o.slug, logoUrl: o.logoUrl });
        await this.audit.record(tx, {
          organizationId: tenant.organizationId,
          actor: { type: 'USER', userId: principal.userId, membershipId: tenant.membershipId },
          action: 'organization.updated',
          resource: { type: 'organization', id: tenant.organizationId },
          metadata: { before: pick(before), after: pick(after) },
        });
        if (before.name !== after.name || before.slug !== after.slug) {
          await writeOutboxEvent<OrganizationUpdatedEvent['type'], OrganizationUpdatedEvent['payload']>(tx, {
            source: 'core-api',
            type: EVENT_TYPES.ORGANIZATION_UPDATED,
            aggregateType: 'organization',
            aggregateId: after.id,
            organizationId: after.id,
            payload: { organizationId: after.id, name: after.name, slug: after.slug },
          });
        }
        return after;
      });
      return toOrganization(updated);
    } catch (error) {
      if (isUniqueViolation(error)) throw slugTaken();
      throw error;
    }
  }

  async listMine(principal: AuthPrincipal): Promise<MyOrganization[]> {
    const rows = await this.memberships.listActiveForUser(principal.userId);
    return rows.map((row) => ({
      id: row.organization.id,
      name: row.organization.name,
      slug: row.organization.slug,
      logoUrl: row.organization.logoUrl,
      status: row.organization.status.toLowerCase() as OrganizationStatus,
      membershipId: row.membershipId,
      roles: row.roles,
    }));
  }
}
