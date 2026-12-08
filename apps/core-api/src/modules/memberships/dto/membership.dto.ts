import { emptyCommandRequestSchema, listMembersQuerySchema, suspendMemberRequestSchema } from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class ListMembersQueryDto extends createZodDto(listMembersQuerySchema) {}
export class SuspendMemberDto extends createZodDto(suspendMemberRequestSchema) {}
export class EmptyCommandDto extends createZodDto(emptyCommandRequestSchema) {}
