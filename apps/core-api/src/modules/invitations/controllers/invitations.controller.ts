import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AcceptInvitationResponse, Invitation, InvitationPreview } from '@nexuscore/contracts';
import { AppException, InjectConfig, type PaginatedResult, Public } from '@nexuscore/service-kit';

import { FixedWindowRateLimiter } from '../../../common/fixed-window-rate-limiter.js';
import { ResourceIdPipe } from '../../../common/resource-id.pipe.js';
import type { CoreApiConfig } from '../../../config/core-api.config.js';
import type { AppRequest, AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { CurrentPrincipal, CurrentTenant, RequireVerifiedEmail } from '../../auth/decorators.js';
import { RequirePermissions } from '../../authorization/decorators.js';
import { EmptyCommandDto } from '../../memberships/dto/membership.dto.js';
import { InvitationsService } from '../application/invitations.service.js';
import { CreateInvitationDto, InvitationTokenDto, ListInvitationsQueryDto } from '../dto/invitation.dto.js';

const TOKEN = /^[A-Za-z0-9_-]{20,128}$/;

/** Admin side (API-CONTRACTS §6.7). */
@ApiTags('invitations')
@ApiCookieAuth()
@Controller('orgs/:orgId/invitations')
export class OrgInvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  @RequirePermissions('members.read')
  @ApiOperation({ summary: 'List invitations [page] (?status=)' })
  list(
    @CurrentTenant() tenant: RequestTenant,
    @Query() query: ListInvitationsQueryDto,
  ): Promise<PaginatedResult<Invitation>> {
    return this.invitations.list(tenant, query);
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions('members.create')
  @ApiOperation({ summary: 'Invite by email (roles other than member also need roles.assign); token only in email' })
  create(
    @CurrentTenant() tenant: RequestTenant,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Body() body: CreateInvitationDto,
  ): Promise<Invitation> {
    return this.invitations.create(tenant, principal, body);
  }

  @Post(':invitationId/resend')
  @HttpCode(200)
  @RequirePermissions('members.create')
  @ApiOperation({ summary: 'Resend: rotates the token (old link dies) and extends the expiry' })
  resend(
    @CurrentTenant() tenant: RequestTenant,
    @CurrentPrincipal() principal: AuthPrincipal,
    @Param('invitationId', ResourceIdPipe) id: string,
    @Body() _body: EmptyCommandDto,
  ): Promise<Invitation> {
    return this.invitations.resend(tenant, principal, id);
  }

  @Delete(':invitationId')
  @HttpCode(204)
  @RequirePermissions('members.create')
  @ApiOperation({ summary: 'Revoke a pending invitation' })
  async revoke(@CurrentTenant() tenant: RequestTenant, @Param('invitationId', ResourceIdPipe) id: string) {
    await this.invitations.revoke(tenant, id);
  }
}

/** Invitee side (API-CONTRACTS §6.4). */
@ApiTags('invitations')
@ApiCookieAuth()
@Controller('invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Post('accept')
  @HttpCode(200)
  @RequireVerifiedEmail()
  @ApiOperation({ summary: 'Accept with a verified session whose email matches the invitation' })
  accept(
    @CurrentPrincipal() principal: AuthPrincipal,
    @Body() body: InvitationTokenDto,
  ): Promise<AcceptInvitationResponse> {
    return this.invitations.accept(principal, body.token);
  }

  @Post('decline')
  @HttpCode(204)
  @ApiOperation({ summary: 'Decline (invitation becomes revoked)' })
  async decline(@CurrentPrincipal() principal: AuthPrincipal, @Body() body: InvitationTokenDto): Promise<void> {
    await this.invitations.decline(principal, body.token);
  }
}

/** Public preview for the acceptance page (API-CONTRACTS §6.1), rate-limited per client address. */
@ApiTags('public')
@Public()
@Controller('public/invitations')
export class PublicInvitationsController {
  constructor(
    private readonly invitations: InvitationsService,
    private readonly limiter: FixedWindowRateLimiter,
    @InjectConfig() private readonly config: CoreApiConfig,
  ) {}

  @Get(':token')
  @ApiOperation({ summary: 'Invitation preview (organization, inviter, masked email, expiry) or 410' })
  async preview(@Param('token') token: string, @Req() req: AppRequest): Promise<InvitationPreview> {
    await this.limiter.consume('invitation-preview', req.ip ?? 'unknown', this.config.INVITATION_PREVIEW_RATE_LIMIT);
    if (!TOKEN.test(token))
      throw new AppException('INVITATION_EXPIRED', 'This invitation is no longer valid. Ask for a new invitation.');
    return this.invitations.preview(token);
  }
}
