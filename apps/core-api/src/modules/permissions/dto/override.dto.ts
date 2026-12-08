import { upsertOverrideRequestSchema } from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class UpsertOverrideDto extends createZodDto(upsertOverrideRequestSchema) {}
