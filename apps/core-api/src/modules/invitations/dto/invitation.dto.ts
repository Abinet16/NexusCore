import {
  createInvitationRequestSchema,
  invitationTokenRequestSchema,
  listInvitationsQuerySchema,
} from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class CreateInvitationDto extends createZodDto(createInvitationRequestSchema) {}
export class ListInvitationsQueryDto extends createZodDto(listInvitationsQuerySchema) {}
export class InvitationTokenDto extends createZodDto(invitationTokenRequestSchema) {}
