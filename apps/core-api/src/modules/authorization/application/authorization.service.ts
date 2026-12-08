import { Injectable } from '@nestjs/common';
import type { AuthorizationDecision, PermissionKey, TenantContext } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import { evaluateOrgWide } from '../domain/permission-resolver.js';
import { AuthorizationRepository } from '../infrastructure/authorization.repository.js';

/** Centralised authorization decisions for tenant requests (AUTHORIZATION §5; interim org-wide, see resolver). */
@Injectable()
export class AuthorizationService {
  constructor(private readonly repository: AuthorizationRepository) {}

  async can(ctx: TenantContext, permission: PermissionKey): Promise<AuthorizationDecision> {
    return evaluateOrgWide(await this.repository.loadOrgWideGrants(ctx), permission);
  }

  /** Throws 403 PERMISSION_DENIED (meta.permission) unless every permission is granted. */
  async assertAll(ctx: TenantContext, permissions: readonly PermissionKey[]): Promise<void> {
    if (permissions.length === 0) return;
    const grants = await this.repository.loadOrgWideGrants(ctx);
    for (const permission of permissions) {
      if (!evaluateOrgWide(grants, permission).allowed)
        throw new AppException('PERMISSION_DENIED', 'You do not have permission to perform this action.', {
          meta: { permission },
        });
    }
  }
}
