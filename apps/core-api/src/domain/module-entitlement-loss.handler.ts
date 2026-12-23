/**
 * Core consumer `modules.entitlement-loss` on `events.core` (PLUGIN-ARCHITECTURE §4): `entitlements.changed`
 * with `lostFeatures` containing a `requiredFeature` of an ACTIVE module installation → that installation
 * (and every ACTIVE dependent) becomes INACTIVE with `failure_reason = 'entitlement_lost'` (data retained;
 * re-activation works once the entitlement returns). Same transaction: `authz_version` bump (+ the
 * `authorization.changed` backup event), one audit row per module and one `notification.requested` to the
 * org's module administrators (owners + holders of `modules.manage`). Lifecycle hooks are not run here (the
 * worker has no module server parts); re-delivery is a no-op because only ACTIVE rows are touched.
 */
import { type EntitlementsChangedEvent, EVENT_TYPES, type ModuleManifest, SYSTEM_ROLES } from '@nexuscore/contracts';
import { writeOutboxEvent } from '@nexuscore/service-kit';

import type { CoreEventHandler } from './core-event-handler.js';

export const MODULE_ENTITLEMENT_LOSS_CONSUMER = 'modules.entitlement-loss' as const;

export const moduleEntitlementLossHandler: CoreEventHandler = {
  consumer: MODULE_ENTITLEMENT_LOSS_CONSUMER,
  eventTypes: [EVENT_TYPES.ENTITLEMENTS_CHANGED],
  async handle(event, tx) {
    const { organizationId, lostFeatures } = event.payload as EntitlementsChangedEvent['payload'];
    if (event.organizationId !== organizationId || !Array.isArray(lostFeatures) || lostFeatures.length === 0) return;
    const lost = new Set(lostFeatures);

    const active = await tx.moduleInstallation.findMany({
      where: { organizationId, status: 'ACTIVE' },
      select: {
        id: true,
        module: { select: { key: true, name: true } },
        moduleVersion: { select: { version: true, manifest: true } },
      },
    });
    const info = active.map((i) => ({ ...i, manifest: i.moduleVersion.manifest as unknown as ModuleManifest }));
    const reasons = new Map<string, string[]>(); // module key → lost features / lost dependencies
    for (const i of info) {
      const hit = i.manifest.requiredFeatures.filter((f) => lost.has(f));
      if (hit.length) reasons.set(i.module.key, hit);
    }
    // dependents of a deactivated module cannot stay active
    for (let grew = true; grew;) {
      grew = false;
      for (const i of info) {
        if (reasons.has(i.module.key)) continue;
        const gone = i.manifest.dependencies.map((d) => d.id).filter((d) => reasons.has(d));
        if (gone.length) {
          reasons.set(
            i.module.key,
            gone.map((d) => `dependency:${d}`),
          );
          grew = true;
        }
      }
    }
    const affected = info.filter((i) => reasons.has(i.module.key));
    if (!affected.length) return;

    const now = new Date();
    const moved: typeof affected = [];
    for (const i of affected) {
      const res = await tx.moduleInstallation.updateMany({
        where: { id: i.id, organizationId, status: 'ACTIVE' },
        data: { status: 'INACTIVE', failureReason: 'entitlement_lost', deactivatedAt: now },
      });
      if (res.count === 1) moved.push(i);
    }
    if (!moved.length) return;

    const org = await tx.organization.update({
      where: { id: organizationId },
      data: { authzVersion: { increment: 1 } },
      select: { authzVersion: true },
    });
    await writeOutboxEvent(tx, {
      source: 'core-api',
      type: EVENT_TYPES.AUTHORIZATION_CHANGED,
      aggregateType: 'organization',
      aggregateId: organizationId,
      organizationId,
      payload: { organizationId, authzVersion: org.authzVersion },
    });
    for (const i of moved) {
      const why = reasons.get(i.module.key)!;
      await tx.auditLog.create({
        data: {
          organizationId,
          actorType: 'SYSTEM',
          action: 'modules.deactivated',
          outcome: 'SUCCESS',
          resourceType: 'module_installation',
          resourceId: i.id,
          metadata: {
            moduleKey: i.module.key,
            version: i.moduleVersion.version,
            reason: 'entitlement_lost',
            lost: why,
            source: event.source,
            eventId: event.id,
          },
        },
      });
      await writeOutboxEvent(tx, {
        source: 'core-api',
        type: EVENT_TYPES.MODULE_DEACTIVATED,
        aggregateType: 'module_installation',
        aggregateId: i.id,
        organizationId,
        payload: {
          organizationId,
          moduleKey: i.module.key,
          version: i.moduleVersion.version,
          installationId: i.id,
          reason: 'entitlement_lost',
        },
      });
    }

    const admins = await tx.membership.findMany({
      where: {
        organizationId,
        status: 'ACTIVE',
        roles: {
          some: {
            scopeType: 'organization',
            OR: [
              { role: { isSystem: true, key: SYSTEM_ROLES.OWNER } },
              { role: { permissions: { some: { permission: { key: 'modules.manage' } } } } },
            ],
          },
        },
      },
      select: { userId: true },
    });
    const userIds = [...new Set(admins.map((a) => a.userId))];
    if (!userIds.length) return;
    const names = moved.map((i) => i.module.name).join(', ');
    await writeOutboxEvent(tx, {
      source: 'core-api',
      type: EVENT_TYPES.NOTIFICATION_REQUESTED,
      aggregateType: 'organization',
      aggregateId: organizationId,
      organizationId,
      payload: {
        recipients: { kind: 'users', userIds },
        type: 'module.entitlement_lost',
        title: `Modules deactivated: ${names}`,
        body: `${names} ${moved.length === 1 ? 'was' : 'were'} deactivated because your plan no longer includes the required features. Your data is kept; reactivate after restoring the entitlement.`,
        actionUrl: '/settings/modules',
        data: { modules: moved.map((i) => i.module.key) },
        channels: ['in_app', 'email'],
      },
    });
  },
};
