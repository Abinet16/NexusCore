/**
 * Provider webhooks (API-CONTRACTS §6.9: `POST /webhooks/:provider`, public + signature, raw body) and the
 * platform-admin inspection/replay routes (`/admin/billing/webhook-events`).
 */
import { Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { CURSOR_LIMIT_DEFAULT, CURSOR_LIMIT_MAX } from '@nexuscore/contracts';
import { AppException, paginated, Public, RawResponse } from '@nexuscore/service-kit';
import type { Request } from 'express';

import { CurrentPrincipal, PlatformRoles } from '../../principal/platform-roles.decorator.js';
import type { BillingPrincipal } from '../../principal/principal.types.js';
import { type WebhookEventView, WebhooksService } from '../application/webhooks.service.js';

@ApiTags('webhooks')
@Controller('webhooks')
export class WebhooksController {
  constructor(private readonly webhooks: WebhooksService) {}

  @Post(':provider')
  @Public()
  @RawResponse()
  @HttpCode(200)
  ingest(@Param('provider') provider: string, @Req() req: Request & { rawBody?: Buffer }): Promise<{ received: true }> {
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
