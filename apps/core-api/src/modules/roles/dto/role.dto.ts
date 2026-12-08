import {
  assignRoleRequestSchema,
  createRoleRequestSchema,
  deleteRoleQuerySchema,
  listRolesQuerySchema,
  setRolePermissionsRequestSchema,
  updateRoleRequestSchema,
} from '@nexuscore/contracts';
import { createZodDto } from '@nexuscore/service-kit';

export class ListRolesQueryDto extends createZodDto(listRolesQuerySchema) {}
export class CreateRoleDto extends createZodDto(createRoleRequestSchema) {}
export class UpdateRoleDto extends createZodDto(updateRoleRequestSchema) {}
export class SetRolePermissionsDto extends createZodDto(setRolePermissionsRequestSchema) {}
export class DeleteRoleQueryDto extends createZodDto(deleteRoleQuerySchema) {}
export class AssignRoleDto extends createZodDto(assignRoleRequestSchema) {}
