import { Inject, Injectable } from '@nestjs/common';
import { REDIS_KEYS } from '@nexuscore/contracts';
import type { Logger } from '@nexuscore/observability';
import { LOGGER, REDIS_CLIENT, type Redis } from '@nexuscore/service-kit';

/**
 * Publishes `authz:ver:{orgId}` right after a commit that set/bumped `organizations.authz_version`
 * (AUTHORIZATION §7) so billing-service's principal cache keys follow immediately. Never throws: the
 * `authorization.changed` event is the durable backup (P4).
 */
@Injectable()
export class AuthzVersionPublisher {
  constructor(
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async publish(organizationId: string, authzVersion: number): Promise<void> {
    try {
      await this.redis.set(REDIS_KEYS.authzVersion(organizationId), String(authzVersion));
    } catch (error) {
      this.logger.error({ err: error, organizationId }, 'failed to publish authz version');
    }
  }
}
