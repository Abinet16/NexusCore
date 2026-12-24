/**
 * Provider webhooks (API-CONTRACTS §6.9: `POST /webhooks/:provider`, public + signature, raw body) and the
 * platform-admin inspection/replay routes (`/admin/billing/webhook-events`).
 */
import { Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { CURSOR_LIMIT_DEFAULT, CURSOR_LIMIT_MAX } from '@nexuscore/contracts';
import {
  AppException,
  FixedWindowRateLimiter,
  InjectConfig,
  paginated,
  Public,
  RawResponse,
} from '@nexuscore/service-kit';
import type { Request } from 'express';

import type { BillingServiceConfig } from '../../../config/billing-service.config.js';
import { CurrentPrincipal, PlatformRoles } from '../../principal/platform-roles.decorator.js';
import type { BillingPrincipal } from '../../principal/principal.types.js';
import { type WebhookEventView, WebhooksService } from '../application/webhooks.service.js';

@ApiTags('webhooks')
@Controller('webhooks')
export class WebhooksController {
  constructor(
    private readonly webhooks: WebhooksService,
    private readonly limiter: FixedWindowRateLimiter,
    @InjectConfig() private readonly config: BillingServiceConfig,
  ) {}

  @Post(':provider')
  @Public()
  @RawResponse()
  @HttpCode(200)
  async ingest(
    @Param('provider') provider: string,
    @Req() req: Request & { rawBody?: Buffer },
  ): Promise<{ received: true }> {
    // before any DB work (R-3); fails open: a Redis outage must not drop payment notifications
    await this.limiter.consume('webhooks', req.ip ?? 'unknown', this.config.WEBHOOK_RATE_LIMIT, { failOpen: true });
    if (!req.rawBody) throw new AppException('BAD_REQUEST', 'A JSON body is required.');
    // Expose the request URL (query token auth for ArifPay); set last so clients cannot spoof it.
    return this.webhooks.ingest(provider, req.rawBody, { ...req.headers, 'x-nexuscore-request-url': req.originalUrl });
  }
}

@ApiTags('admin-billing')
@ApiCookieAuth()
@Controller('admin/billing/webhook-events')
export class AdminWebhookEventsController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Get()
  @PlatformRoles('platform_admin')
  async list(@Query('status') status?: string, @Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    const n = Math.min(Math.max(Number.parseInt(limit ?? '', 10) || CURSOR_LIMIT_DEFAULT, 1), CURSOR_LIMIT_MAX);
    if (status && !['failed', 'ignored', 'received', 'processing', 'processed'].includes(status)) {
      throw new AppException('VALIDATION_FAILED', 'Invalid status filter.');
    }
    const { items, nextCursor } = await this.webhooks.listFailed({ limit: n, cursor, status });
    return paginated(items, { type: 'cursor', limit: n, nextCursor });
  }

  @Post(':id/retry')
  @HttpCode(200)
  @PlatformRoles('platform_admin')
  retry(@CurrentPrincipal() p: BillingPrincipal, @Param('id') id: string): Promise<WebhookEventView> {
    return this.webhooks.retry(id, { type: 'platform_admin', userId: p.userId });
  }
}
