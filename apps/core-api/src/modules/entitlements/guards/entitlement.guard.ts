/**
 * EntitlementGuard (BILLING §6.3) — last in the global chain: routes decorated with `@RequireFeature(...)`
 * need every listed feature in a CURRENT snapshot (fail closed 503), 403 ENTITLEMENT_REQUIRED otherwise and
 * 403 SUBSCRIPTION_INACTIVE while suspended. Applied to mutating routes only (reads are never gated).
 */
import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { REQUIRED_FEATURES_KEY } from '@nexuscore/service-kit';

import type { AppRequest } from '../../auth/auth.types.js';
import { EntitlementsClient } from '../application/entitlements.client.js';

@Injectable()
export class EntitlementGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly entitlements: EntitlementsClient,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const features = this.reflector.getAllAndOverride<string[] | undefined>(REQUIRED_FEATURES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!features?.length) return true;
    const tenant = context.switchToHttp().getRequest<AppRequest>().tenant;
    if (!tenant) return true; // only tenant routes carry features
    const { response } = await this.entitlements.resolve(tenant.organizationId, {
      mode: 'write',
      mirrorVersion: tenant.entitlementsVersion,
    });
    for (const feature of features) this.entitlements.assertFeature(response.snapshot, feature);
    return true;
  }
}
