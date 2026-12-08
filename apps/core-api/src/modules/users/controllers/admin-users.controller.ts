import { Controller, HttpCode, Param, Post } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdminUserStatus } from '@nexuscore/contracts';

import type { AuthPrincipal } from '../../auth/auth.types.js';
import { CurrentPrincipal, PlatformRoles } from '../../auth/decorators.js';
import { UsersService } from '../application/users.service.js';
import { UserIdParamDto } from '../dto/profile.dto.js';

/** Platform administration of user accounts (API-CONTRACTS §6.16). */
@ApiTags('admin')
@ApiCookieAuth()
@PlatformRoles('PLATFORM_ADMIN')
@Controller('admin/users/:userId')
export class AdminUsersController {
  constructor(private readonly users: UsersService) {}

  @Post('disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Disable a user: blocks sign-in and revokes all sessions immediately' })
  disable(@CurrentPrincipal() actor: AuthPrincipal, @Param() params: UserIdParamDto): Promise<AdminUserStatus> {
    return this.users.disable(actor, params.userId);
  }

  @Post('enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Re-enable a disabled user' })
  enable(@CurrentPrincipal() actor: AuthPrincipal, @Param() params: UserIdParamDto): Promise<AdminUserStatus> {
    return this.users.enable(actor, params.userId);
  }
}
