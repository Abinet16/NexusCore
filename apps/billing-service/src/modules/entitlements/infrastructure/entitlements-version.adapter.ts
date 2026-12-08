/**
 * Post-commit publisher of `ent:ver:{orgId}` (owner billing-service; BILLING §6.2, ARCHITECTURE §6.4).
 * "Set if greater" (Lua) so concurrent commits never move the key backwards. Failures are logged only:
 * core falls back to its `organizations.entitlements_version` mirror (updated by the `entitlements.changed`
 * consumer), so a lost write delays — never corrupts — entitlement freshness.
 */
import { Inject, Injectable, Optional } from '@nestjs/common';
import { REDIS_KEYS } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { LOGGER, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

const SET_IF_GREATER = `
local current = redis.call('GET', KEYS[1])
if (not current) or tonumber(current) < tonumber(ARGV[1]) then
  redis.call('SET', KEYS[1], ARGV[1])
  return 1
end
return 0`;

@Injectable()
export class EntitlementsVersionPublisher {
  constructor(
    @Optional() @Inject(REDIS_CLIENT) private readonly redis: Redis | null,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async publish(organizationId: string, version: number): Promise<void> {
    await this.publishMany(new Map([[organizationId, version]]));
  }

  async publishMany(versions: ReadonlyMap<string, number>): Promise<void> {
    if (!this.redis || versions.size === 0) return;
    try {
      const pipeline = this.redis.pipeline();
      for (const [organizationId, version] of versions)
        pipeline.eval(SET_IF_GREATER, 1, REDIS_KEYS.entitlementsVersion(organizationId), String(version));
      await pipeline.exec();
    } catch (error) {
      this.logger.warn(
        { err: error, organizations: versions.size },
        'failed to publish ent:ver (core uses its mirror)',
      );
    }
  }
}
