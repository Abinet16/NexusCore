/**
 * ModuleActiveGuard (PLUGIN-ARCHITECTURE §8) — global, after TenantContextGuard and before PermissionsGuard. Applies to
 * routes mounted under `/orgs/:orgId/m/<moduleKey>`:
 *   no installation (or UNINSTALLED) in this org → 404 NOT_FOUND (no existence oracle across orgs)
 *   installation not ACTIVE                       → 403 MODULE_NOT_ACTIVE
 *   a required feature no longer enabled          → 403 ENTITLEMENT_REQUIRED (the worker deactivates the module shortly after)
 * On success `req.moduleContext` carries the {@link ModuleContext} handed to module code.
 */
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import type { ModuleManifest } from '@nexuscore/contracts';
import { AppException } from '@nexuscore/service-kit';

import type { AppRequest } from '../../auth/auth.types.js';
import { EntitlementsClient } from '../../entitlements/application/entitlements.client.js';
import { ModuleInstallationsRepository } from '../../module-installations/infrastructure/module-installations.repository.js';
import { bindTenant, type ModuleRequest } from '../module-context.js';

const MODULE_ROUTE = /\/orgs\/:orgId\/m\/([^/]+)/;

@Injectable()
export class ModuleActiveGuard implements CanActivate {
  constructor(
    private readonly installations: ModuleInstallationsRepository,
    private readonly entitlements: EntitlementsClient,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const req = context.switchToHttp().getRequest<AppRequest & ModuleRequest>();
    const moduleKey = MODULE_ROUTE.exec((req.route as { path?: string } | undefined)?.path ?? '')?.[1];
    if (!moduleKey || !req.tenant) return true;
    const notFound = () => new AppException('NOT_FOUND', 'The requested resource was not found.');

    const row = await this.installations.find(req.tenant.organizationId, moduleKey);
    if (!row || row.status === 'UNINSTALLED') throw notFound();
    if (row.status !== 'ACTIVE')
      throw new AppException('MODULE_NOT_ACTIVE', 'This module is not active in the organization.', {
        meta: { moduleKey },
      });

    const manifest = row.moduleVersion.manifest as unknown as ModuleManifest;
    const resolved = await this.entitlements.resolve(req.tenant.organizationId, {
      mode: 'read',
      mirrorVersion: req.tenant.entitlementsVersion,
    });
    // unknown snapshot (billing down, nothing cached) → the ACTIVE status stays authoritative
    if (resolved)
      for (const feature of manifest.requiredFeatures)
        if (!resolved.response.snapshot.features[feature]?.enabled)
          throw new AppException('ENTITLEMENT_REQUIRED', 'Your plan does not include this feature.', {
            meta: { feature },
          });

    const ctx = {
      organizationId: req.tenant.organizationId,
      moduleKey,
      installationId: row.id,
      configuration: {
        ...(manifest.defaultConfiguration ?? {}),
        ...((row.configuration?.values as Record<string, unknown> | null) ?? {}),
      },
      actor: { type: 'user' as const, userId: req.tenant.userId },
    };
    bindTenant(ctx, req.tenant);
    req.moduleContext = ctx;
    return true;
  }
}
