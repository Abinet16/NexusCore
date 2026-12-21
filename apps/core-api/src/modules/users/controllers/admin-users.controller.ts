import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AdminUserDetail, AdminUserStatus, AdminUserSummary } from '@nexuscore/contracts';
import type { PaginatedResult } from '@nexuscore/service-kit';

import type { AuthPrincipal } from '../../auth/auth.types.js';
import { CurrentPrincipal, PlatformRoles } from '../../auth/decorators.js';
import { UsersService } from '../application/users.service.js';
import { AdminListUsersQueryDto, UserIdParamDto } from '../dto/profile.dto.js';

/** Platform administration of user accounts (API-CONTRACTS §6.16). */
@ApiTags('admin')
@ApiCookieAuth()
@Controller('admin/users')
export class AdminUsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'List/search users [page] (?q=&status=&platformRole=&sort=)' })
  list(@Query() q: AdminListUsersQueryDto): Promise<PaginatedResult<AdminUserSummary>> {
    return this.users.adminList(q);
  }

  @Get(':userId')
  @PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'User detail with organization memberships' })
  detail(@Param() params: UserIdParamDto): Promise<AdminUserDetail> {
    return this.users.adminDetail(params.userId);
  }

  @Post(':userId/disable')
  @HttpCode(200)
  @PlatformRoles('PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Disable a user: blocks sign-in and revokes all sessions immediately' })
  disable(@CurrentPrincipal() actor: AuthPrincipal, @Param() params: UserIdParamDto): Promise<AdminUserStatus> {
    return this.users.disable(actor, params.userId);
  }

  @Post(':userId/enable')
  @HttpCode(200)
  @PlatformRoles('PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Re-enable a disabled user' })
  enable(@CurrentPrincipal() actor: AuthPrincipal, @Param() params: UserIdParamDto): Promise<AdminUserStatus> {
    return this.users.enable(actor, params.userId);
  }
}
