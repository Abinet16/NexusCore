import { createZodDto } from '@nexuscore/service-kit';
import { z } from 'zod';

export const installModuleSchema = z.strictObject({
  version: z.string().min(1).max(50).optional(),
  configuration: z.record(z.string(), z.unknown()).optional(),
});
export const configureModuleSchema = z.strictObject({ values: z.record(z.string(), z.unknown()) });
/** `{ confirm: true }` — checked by the service AFTER the installation lookup (404 before 400). */
export const uninstallModuleSchema = z.strictObject({ confirm: z.literal(true) });
export const emptyBodySchema = z.strictObject({});

export class InstallModuleDto extends createZodDto(installModuleSchema) {}
export class ConfigureModuleDto extends createZodDto(configureModuleSchema) {}
export class EmptyBodyDto extends createZodDto(emptyBodySchema) {}
