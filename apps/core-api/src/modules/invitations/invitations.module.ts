import { Module } from '@nestjs/common';

import { FixedWindowRateLimiter } from '../../common/fixed-window-rate-limiter.js';
import { InvitationsService } from './application/invitations.service.js';
import {
  InvitationsController,
  OrgInvitationsController,
  PublicInvitationsController,
} from './controllers/invitations.controller.js';
import { InvitationsRepository } from './infrastructure/invitations.repository.js';

/** InvitationsModule (P4-5): admin create/list/resend/revoke, invitee accept/decline, public preview. */
@Module({
  controllers: [OrgInvitationsController, InvitationsController, PublicInvitationsController],
  providers: [InvitationsService, InvitationsRepository, FixedWindowRateLimiter],
})
export class InvitationsModule {}
