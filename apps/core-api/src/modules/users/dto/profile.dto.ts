import { adminListUsersQuerySchema, updateProfileRequestSchema } from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';
import { z } from 'zod';

export class UpdateProfileDto extends createZodDto(updateProfileRequestSchema) {}

export class UserIdParamDto extends createZodDto(z.strictObject({ userId: z.uuid() })) {}

export class AdminListUsersQueryDto extends createZodDto(adminListUsersQuerySchema) {}
