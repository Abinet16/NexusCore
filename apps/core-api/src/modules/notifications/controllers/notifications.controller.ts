import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { NotificationPreferenceView, NotificationView } from '@nexuscore/contracts';
import type { PaginatedResult } from '@nexuscore/service-kit';

import { ResourceIdPipe } from '../../../common/resource-id.pipe.js';
import type { AuthPrincipal } from '../../auth/auth.types.js';
import { CurrentPrincipal } from '../../auth/decorators.js';
import { NotificationsService } from '../application/notifications.service.js';
import {
  ListNotificationsQueryDto,
  ReadAllDto,
  UnreadCountQueryDto,
  UpdateNotificationPreferencesDto,
} from '../dto/notifications.dto.js';

/** API-CONTRACTS §6.3 — the caller's own notifications and preferences (no organization permission needed). */
@ApiTags('me')
@ApiCookieAuth()
@Controller('me')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get('notifications')
  @ApiOperation({ summary: 'List own in-app notifications [cursor] (?unread=true&organizationId=)' })
  list(
    @CurrentPrincipal() principal: AuthPrincipal,
    @Query() query: ListNotificationsQueryDto,
  ): Promise<PaginatedResult<NotificationView>> {
    return this.notifications.list(principal, query);
  }

  @Get('notifications/unread-count')
  @ApiOperation({ summary: 'Own unread notification count (?organizationId=)' })
  unreadCount(@CurrentPrincipal() principal: AuthPrincipal, @Query() query: UnreadCountQueryDto) {
    return this.notifications.unreadCount(principal, query.organizationId);
  }

  @Post('notifications/read-all')
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark all own notifications read (optionally of one organization)' })
  readAll(@CurrentPrincipal() principal: AuthPrincipal, @Body() body: ReadAllDto): Promise<void> {
    return this.notifications.markAllRead(principal, body.organizationId);
  }

  @Post('notifications/:id/read')
  @HttpCode(204)
  @ApiOperation({ summary: 'Mark one own notification read' })
  read(@CurrentPrincipal() principal: AuthPrincipal, @Param('id', ResourceIdPipe) id: string): Promise<void> {
    return this.notifications.markRead(principal, id);
  }

  @Get('notification-preferences')
  @ApiOperation({ summary: 'Own notification preferences (every type x supported channel, defaults merged)' })
  preferences(@CurrentPrincipal() principal: AuthPrincipal): Promise<NotificationPreferenceView[]> {
    return this.notifications.getPreferences(principal);
  }

  @Put('notification-preferences')
  @ApiOperation({ summary: 'Update own notification preferences' })
  updatePreferences(
    @CurrentPrincipal() principal: AuthPrincipal,
    @Body() body: UpdateNotificationPreferencesDto,
  ): Promise<NotificationPreferenceView[]> {
    return this.notifications.updatePreferences(principal, body);
  }
}
