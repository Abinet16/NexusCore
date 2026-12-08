/**
 * AuthorizationService — the single authorization decision point of core-api (AUTHORIZATION §5).
 *
 *   1–3  session, organization, ACTIVE membership      → SessionGuard / TenantContextGuard (before this)
 *   4    permission valid in the org (core or module ACTIVE in it), else UNKNOWN_PERMISSION / MODULE_INACTIVE
 *   5    compiled permission set of the membership: request memo → Redis `authz:v1:{O}:{M}:{authzVersion}` → DB
 *   6–9  shared pure evaluator (`@nexuscore/service-kit`): explicit deny precedence, default deny
 *
 * Every decision uses the `authzVersion` read with the membership on this request, so a committed change
 * (which bumps the version) is effective on the next request — in core and, through `authz:ver`, in billing.
 */
import { Inject, Injectable } from '@nestjs/common';
import type {
  AuthorizationDecision,
  CompiledPermissionSet,
  EffectivePermissions,
  ResourceRef,
  TenantContext,
} from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { AppException, effectiveOrgPermissions, evaluatePermission, LOGGER } from '@nexuscore/service-kit';

import type { CoreTx } from '../../../database/transaction-host.js';
import { compilePermissionSet, explainPermissions, type PermissionCatalog } from '../domain/permission-set.js';
import { AuthorizationRepository } from '../infrastructure/authorization.repository.js';
import { PermissionSetCache } from './permission-set.cache.js';

/** The tenant facts a decision needs (a RequestTenant, or a context built by an internal API). */
export type AuthzSubject = Pick<TenantContext, 'organizationId' | 'membershipId' | 'authzVersion'>;

const deniedException = (permission: string) =>
  new AppException('PERMISSION_DENIED', 'You do not have permission to perform this action.', {
    meta: { permission },
  });

@Injectable()
export class AuthorizationService {
  /** Per-request memo (subjects are per-request objects): AUTHORIZATION §7 "Request memo". */
  private readonly memo = new WeakMap<object, Promise<CompiledPermissionSet>>();
  private readonly catalogMemo = new WeakMap<object, Promise<PermissionCatalog>>();

  constructor(
    private readonly repository: AuthorizationRepository,
    private readonly cache: PermissionSetCache,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  /** Permissions valid in the subject's organization (core + ACTIVE modules) → scopable resource types. */
  catalog(subject: AuthzSubject): Promise<PermissionCatalog> {
    let pending = this.catalogMemo.get(subject);
    if (!pending) {
      pending = this.loadCatalog(subject);
      this.catalogMemo.set(subject, pending);
    }
    return pending;
  }

  private async loadCatalog({ organizationId, authzVersion }: AuthzSubject): Promise<PermissionCatalog> {
    const cached = await this.cache.getCatalog(organizationId, authzVersion);
    if (cached) return new Map(cached);
    const rows = await this.repository.loadCatalog(organizationId);
    const entries: [string, string[]][] = rows.map((r) => [r.key, r.scopableResourceTypes]);
    await this.cache.putCatalog(organizationId, authzVersion, entries);
    return new Map(entries);
  }

  /** Compiled permission set of the subject's membership (memo → Redis → DB). */
  permissionSet(subject: AuthzSubject): Promise<CompiledPermissionSet> {
    let pending = this.memo.get(subject);
    if (!pending) {
      pending = this.loadSet(subject);
      this.memo.set(subject, pending);
      pending.catch(() => this.memo.delete(subject));
    }
    return pending;
  }

  private async loadSet(subject: AuthzSubject): Promise<CompiledPermissionSet> {
    const { organizationId, membershipId, authzVersion } = subject;
    const cached = await this.cache.getSet(organizationId, membershipId, authzVersion);
    if (cached && (!cached.nextExpiry || Date.parse(cached.nextExpiry) > Date.now())) return cached;
    const [catalog, rows] = await Promise.all([
      this.catalog(subject),
      this.repository.loadMembershipRows({ organizationId }, membershipId),
    ]);
    const set = compilePermissionSet(organizationId, rows, catalog);
    await this.cache.putSet(organizationId, membershipId, authzVersion, set);
    return set;
  }

  async can(subject: AuthzSubject, permission: string, resource?: ResourceRef): Promise<AuthorizationDecision> {
    const catalog = await this.catalog(subject);
    if (!catalog.has(permission)) {
      // Module permission of a module not ACTIVE in this org, or a programming error (unknown key).
      const moduleStyle = permission.split('.').length === 3;
      if (!moduleStyle) this.logger.error({ permission }, 'authorization check for an unknown permission');
      return { allowed: false, reason: moduleStyle ? 'MODULE_INACTIVE' : 'UNKNOWN_PERMISSION' };
    }
    return evaluatePermission(await this.permissionSet(subject), subject.organizationId, permission, resource);
  }

  /** Throws 403 PERMISSION_DENIED (`meta.permission`) unless allowed. */
  async assert(subject: AuthzSubject, permission: string, resource?: ResourceRef): Promise<void> {
    if (!(await this.can(subject, permission, resource)).allowed) throw deniedException(permission);
  }

  /** First permission of `permissions` that is NOT allowed, or null when all are. */
  async firstDenied(subject: AuthzSubject, permissions: readonly string[], resource?: ResourceRef) {
    for (const permission of permissions)
      if (!(await this.can(subject, permission, resource)).allowed) return permission;
    return null;
  }

  async assertAll(subject: AuthzSubject, permissions: readonly string[], resource?: ResourceRef): Promise<void> {
    const denied = await this.firstDenied(subject, permissions, resource);
    if (denied) throw deniedException(denied);
  }

  async assertAny(subject: AuthzSubject, permissions: readonly string[], resource?: ResourceRef): Promise<void> {
    for (const permission of permissions) if ((await this.can(subject, permission, resource)).allowed) return;
    throw deniedException(permissions[0] ?? 'unknown');
  }

  /** Org-wide effective permission keys of the subject (UI gating via /context, grant ceiling). */
  async effectivePermissions(subject: AuthzSubject): Promise<string[]> {
    return effectiveOrgPermissions(await this.permissionSet(subject));
  }

  /** Explain view for any membership of the subject's org (not cached: reads the rows). */
  async explain(subject: AuthzSubject, membershipId: string, tx?: CoreTx): Promise<EffectivePermissions> {
    const [catalog, rows] = await Promise.all([
      this.catalog(subject),
      this.repository.loadMembershipRows({ organizationId: subject.organizationId }, membershipId, tx),
    ]);
    return explainPermissions(subject.organizationId, membershipId, rows, catalog);
  }
}
