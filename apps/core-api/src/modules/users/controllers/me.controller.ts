import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { MeResponse, UserProfile } from '@nexuscore/contracts';

import type { AuthPrincipal } from '../../auth/auth.types.js';
import { CurrentPrincipal } from '../../auth/decorators.js';
import { UsersService } from '../application/users.service.js';
import { UpdateProfileDto } from '../dto/profile.dto.js';

@ApiTags('me')
@ApiCookieAuth()
@Controller('me')
export class MeController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'The signed-in user, platform role and email verification state' })
  me(@CurrentPrincipal() principal: AuthPrincipal): Promise<MeResponse> {
    return this.users.getMe(principal);
  }

  @Patch()
  @ApiOperation({ summary: 'Update own profile (name, image)' })
  update(@CurrentPrincipal() principal: AuthPrincipal, @Body() body: UpdateProfileDto): Promise<UserProfile> {
    return this.users.updateProfile(principal, body);
  }
}
