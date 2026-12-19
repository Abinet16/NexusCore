import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import type { RequestTenant } from '../../auth/auth.types.js';
import { CurrentTenant } from '../../auth/decorators.js';
import { RequirePermissions } from '../../authorization/decorators.js';
import { ModuleInstallationsService } from '../application/module-installations.service.js';
import { ConfigureModuleDto, EmptyBodyDto, InstallModuleDto } from '../dto/module-installations.dto.js';

/** API-CONTRACTS §6.15 (installations). `GET modules/catalog` is served by ModulesRegistryModule. */
@ApiTags('modules')
@ApiCookieAuth()
@Controller('orgs/:orgId/modules')
export class ModuleInstallationsController {
  constructor(private readonly installations: ModuleInstallationsService) {}

  @Get()
  @RequirePermissions('modules.read')
  @ApiOperation({ summary: 'Installed modules of the organization' })
  list(@CurrentTenant() tenant: RequestTenant) {
    return this.installations.list(tenant);
  }

  @Get(':moduleKey')
  @RequirePermissions('modules.read')
  @ApiOperation({ summary: 'Installation detail' })
  get(@CurrentTenant() tenant: RequestTenant, @Param('moduleKey') key: string) {
    return this.installations.get(tenant, key);
  }

  @Post(':moduleKey/install')
  @RequirePermissions('modules.install')
  @ApiOperation({ summary: 'Install a module (lifecycle hooks run as a job: status installing → active | failed)' })
  install(@CurrentTenant() tenant: RequestTenant, @Param('moduleKey') key: string, @Body() body: InstallModuleDto) {
    return this.installations.install(tenant, key, body);
  }

  @Post(':moduleKey/activate')
  @HttpCode(200)
  @RequirePermissions('modules.manage')
  @ApiOperation({ summary: 'Activate an inactive module (entitlement and dependencies re-checked)' })
  activate(@CurrentTenant() tenant: RequestTenant, @Param('moduleKey') key: string, @Body() _body: EmptyBodyDto) {
    return this.installations.activate(tenant, key);
  }

  @Post(':moduleKey/deactivate')
  @HttpCode(200)
  @RequirePermissions('modules.manage')
  @ApiOperation({ summary: 'Deactivate a module (409 while an active module depends on it)' })
  deactivate(@CurrentTenant() tenant: RequestTenant, @Param('moduleKey') key: string, @Body() _body: EmptyBodyDto) {
    return this.installations.deactivate(tenant, key);
  }

  @Delete(':moduleKey')
  @HttpCode(202)
  @RequirePermissions('modules.install')
  @ApiOperation({ summary: 'Uninstall a module (uninstalling → uninstalled; data retained per manifest)' })
  uninstall(@CurrentTenant() tenant: RequestTenant, @Param('moduleKey') key: string, @Body() body: unknown) {
    return this.installations.uninstall(tenant, key, body);
  }

  @Get(':moduleKey/configuration')
  @RequirePermissions('modules.read')
  @ApiOperation({ summary: 'Configuration values and schema' })
  getConfiguration(@CurrentTenant() tenant: RequestTenant, @Param('moduleKey') key: string) {
    return this.installations.getConfiguration(tenant, key);
  }

  @Put(':moduleKey/configuration')
  @RequirePermissions('modules.manage')
  @ApiOperation({ summary: 'Replace configuration values (validated against the manifest schema, defaults applied)' })
  configure(@CurrentTenant() tenant: RequestTenant, @Param('moduleKey') key: string, @Body() body: ConfigureModuleDto) {
    return this.installations.configure(tenant, key, body.values);
  }
}
