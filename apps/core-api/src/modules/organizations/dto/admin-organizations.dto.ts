import {
  adminListOrganizationsQuerySchema,
  adminSuspendOrganizationRequestSchema,
  emptyCommandRequestSchema,
} from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';
import { z } from 'zod';

export class AdminListOrganizationsQueryDto extends createZodDto(adminListOrganizationsQuerySchema) {}
export class AdminSuspendOrganizationDto extends createZodDto(adminSuspendOrganizationRequestSchema) {}
export class AdminReactivateOrganizationDto extends createZodDto(emptyCommandRequestSchema) {}
export class AdminOrganizationIdParamDto extends createZodDto(
  z.strictObject({ organizationId: z.string().min(1).max(64) }),
) {}
