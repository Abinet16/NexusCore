import { createOrganizationRequestSchema, updateOrganizationRequestSchema } from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class CreateOrganizationDto extends createZodDto(createOrganizationRequestSchema) {}
export class UpdateOrganizationDto extends createZodDto(updateOrganizationRequestSchema) {}
