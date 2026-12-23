/**
 * Anti-privilege-escalation rules (AUTHORIZATION §6), enforced in the RBAC services in addition to the
 * route permission:
 *   1. grant ceiling — granting (role create/edit/assign, ALLOW override, invitation roles) requires the actor
 *      to currently hold, effective and org-wide, every permission granted → 422 PRIVILEGE_ESCALATION
 *   2. only owners assign/remove `owner` (and act on owner memberships)        → 422 PRIVILEGE_ESCALATION
 *   3. last ACTIVE owner cannot be removed/suspended/demoted/leave             → 422 BUSINESS_RULE_VIOLATION
 *   4. no self-modification of roles/overrides/status (except leaving)         → 422 BUSINESS_RULE_VIOLATION
 *   6. overrides never target owner memberships                                → 422 BUSINESS_RULE_VIOLATION
 */
import { Injectable } from '@nestjs/common';
import { SYSTEM_ROLES, type TenantContext } from '@nexuscore/contracts';

import type { CoreTx } from '../../../database/transaction-host.js';
import { hasOwnerRole, isOrgScope } from '../domain/permission-set.js';
import { rbacErrors } from '../domain/rbac-errors.js';
import {
  AuthorizationRepository,
  type MembershipAccessRow,
  MembershipAccessRepository,
} from '../infrastructure/authorization.repository.js';
import { AuthorizationService, type AuthzSubject } from './authorization.service.js';

export type Actor = AuthzSubject & Pick<TenantContext, 'userId'>;

@Injectable()
export class AccessPolicy {
  constructor(
    private readonly authz: AuthorizationService,
    private readonly memberships: MembershipAccessRepository,
    private readonly repository: AuthorizationRepository,
  ) {}

  async assertCanGrant(actor: Actor, permissionKeys: Iterable<string>): Promise<void> {
    const [held, catalog] = await Promise.all([
      this.authz.effectivePermissions(actor).then((keys) => new Set(keys)),
      this.authz.catalog(actor),
    ]);
    const missing = [...permissionKeys].filter((k) => !held.has(k));
    if (!missing.length) return;
    // AUTHORIZATION §5/§6: a module permission not valid in this org (module not installed/ACTIVE) is inert now,
    // but becomes effective for every holder of the role on activation. So it is grantable only if the actor
    // would hold it: owner, or an org-wide raw role grant (not filtered by module activation) without a DENY.
    const inert = missing.filter((k) => !catalog.has(k));
    const moduleOwned = inert.length ? await this.repository.moduleOwnedKeys(inert) : new Set<string>();
    let rawHeld: Set<string> | null = null;
    let owner = false;
    for (const key of missing) {
      if (!moduleOwned.has(key)) throw rbacErrors.escalation(key);
      if (rawHeld === null) {
        const rows = await this.repository.loadMembershipRows(actor, actor.membershipId);
        owner = hasOwnerRole(actor.organizationId, rows);
        const denied = new Set(
          rows.overrides
            .filter((o) => o.effect === 'DENY' && isOrgScope(actor.organizationId, o.scopeType, o.scopeId))
            .map((o) => o.permissionKey),
        );
        rawHeld = new Set(
          rows.assignments
            .filter((a) => isOrgScope(actor.organizationId, a.scopeType, a.scopeId))
            .flatMap((a) => a.role.permissionKeys)
            .filter((k) => !denied.has(k)),
        );
      }
      if (!owner && !rawHeld.has(key)) throw rbacErrors.escalation(key);
    }
  }

  /**
   * Granting roles (assignment, invitation): the system `owner` role needs an owner actor (rule 2); any
   * other role's permissions must all be held by the actor (rule 1).
   */
  async assertCanGrantRoles(
    actor: Actor,
    roles: readonly { key: string; isSystem: boolean; permissionKeys: readonly string[] }[],
    tx?: CoreTx,
  ): Promise<void> {
    if (roles.some((r) => r.isSystem && r.key === SYSTEM_ROLES.OWNER)) await this.assertActorIsOwner(actor, tx);
    await this.assertCanGrant(
      actor,
      new Set(roles.filter((r) => !(r.isSystem && r.key === SYSTEM_ROLES.OWNER)).flatMap((r) => r.permissionKeys)),
    );
  }

  assertNotSelf(actor: Actor, targetMembershipId: string): void {
    if (actor.membershipId === targetMembershipId) throw rbacErrors.selfModification();
  }

  async isOwner(actor: Actor, tx?: CoreTx): Promise<boolean> {
    return (await this.memberships.find(actor, actor.membershipId, tx))?.isOwner === true;
  }

  async assertActorIsOwner(actor: Actor, tx?: CoreTx): Promise<void> {
    if (!(await this.isOwner(actor, tx))) throw rbacErrors.ownerOnly();
  }

  /** A membership of the actor's org that is not REMOVED, else 404 (also for other tenants' ids). */
  async targetMembership(actor: Actor, membershipId: string, tx?: CoreTx): Promise<MembershipAccessRow> {
    const target = await this.memberships.find(actor, membershipId, tx);
    if (!target || target.status === 'REMOVED') throw rbacErrors.memberNotFound();
    return target;
  }

  /** Run inside the change's transaction AFTER the write: rolls the change back if no ACTIVE owner is left. */
  async assertOwnerRemains(actor: Pick<TenantContext, 'organizationId'>, tx: CoreTx): Promise<void> {
    if ((await this.memberships.countActiveOwners(actor, tx)) === 0) throw rbacErrors.lastOwner();
  }
}
