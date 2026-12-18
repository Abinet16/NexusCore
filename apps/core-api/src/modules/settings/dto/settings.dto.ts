import { updateSettingsRequestSchema } from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class UpdateSettingsDto extends createZodDto(updateSettingsRequestSchema) {}
