import { Body, Controller, Get, Patch } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { SettingsMap } from '@nexuscore/contracts';

import type { AuthPrincipal, RequestTenant } from '../../auth/auth.types.js';
import { AllowWithoutTwoFactor, CurrentPrincipal, CurrentTenant, PlatformRoles } from '../../auth/decorators.js';
import { RequirePermissions } from '../../authorization/decorators.js';
import { SettingsService } from '../application/settings.service.js';
import { UpdateSettingsDto } from '../dto/settings.dto.js';

/** API-CONTRACTS §6.14. */
@ApiTags('settings')
@ApiCookieAuth()
@Controller('orgs/:orgId/settings')
export class OrgSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @AllowWithoutTwoFactor()
  @RequirePermissions('settings.read')
  @ApiOperation({ summary: 'Effective organization settings (registry defaults merged)' })
  get(@CurrentTenant() tenant: RequestTenant): Promise<SettingsMap> {
    return this.settings.getOrg(tenant);
  }

  @Patch()
  @AllowWithoutTwoFactor()
  @RequirePermissions('settings.manage')
  @ApiOperation({ summary: 'Update organization settings (keys validated by the registry; null resets)' })
  update(@CurrentTenant() tenant: RequestTenant, @Body() body: UpdateSettingsDto): Promise<SettingsMap> {
    return this.settings.updateOrg(tenant, body);
  }
}

/** API-CONTRACTS §6.3: the caller's own settings. */
@ApiTags('me')
@ApiCookieAuth()
@Controller('me/settings')
export class MeSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Own effective settings (defaults merged)' })
  get(@CurrentPrincipal() principal: AuthPrincipal): Promise<SettingsMap> {
    return this.settings.getUser(principal);
  }

  @Patch()
  @ApiOperation({ summary: 'Update own settings (null resets a key)' })
  update(@CurrentPrincipal() principal: AuthPrincipal, @Body() body: UpdateSettingsDto): Promise<SettingsMap> {
    return this.settings.updateUser(principal, body);
  }
}

/** API-CONTRACTS §6.16: platform support reads, platform admin writes. */
@ApiTags('admin')
@ApiCookieAuth()
@Controller('admin/settings')
export class AdminSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @PlatformRoles('PLATFORM_SUPPORT', 'PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Platform settings (support: read-only, sensitive values hidden)' })
  get(@CurrentPrincipal() principal: AuthPrincipal): Promise<SettingsMap> {
    return this.settings.getPlatform(principal.platformRole === 'PLATFORM_ADMIN');
  }

  @Patch()
  @PlatformRoles('PLATFORM_ADMIN')
  @ApiOperation({ summary: 'Update platform settings (admin only; null resets)' })
  update(@CurrentPrincipal() principal: AuthPrincipal, @Body() body: UpdateSettingsDto): Promise<SettingsMap> {
    return this.settings.updatePlatform(principal, body);
  }
}
