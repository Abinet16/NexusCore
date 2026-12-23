/** OpenAPI generation without infrastructure (`generateOpenApiDocument`, `pnpm docs:openapi`). */
import { Body, Controller, Get, Injectable, Module, Post } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

import { generateOpenApiDocument } from '../bootstrap/bootstrap.js';

class CreateThingDto extends createZodDto(z.strictObject({ name: z.string().min(2) })) {}

const instantiated: string[] = [];

/** A provider that would connect to infrastructure: preview mode must never construct it. */
@Injectable()
class Connection {
  constructor() {
    instantiated.push('Connection');
    throw new Error('connected to infrastructure');
  }
}

@Controller('orgs/:orgId/things')
class ThingsController {
  constructor(private readonly connection: Connection) {}
  @Get(':thingId')
  one() {
    return this.connection;
  }
  @Post()
  create(@Body() body: CreateThingDto) {
    return body;
  }
}

@ApiExcludeController()
@Controller('internal/v1')
class InternalController {
  @Get('secret')
  secret() {
    return {};
  }
}

@Controller('modules-mounted')
class MountedController {
  @Get('x')
  x() {
    return {};
  }
}

@Module({ providers: [Connection], controllers: [MountedController] })
class MountedModule {}

@Module({ providers: [Connection], controllers: [ThingsController, InternalController], imports: [MountedModule] })
class RootModule {}

describe('generateOpenApiDocument', () => {
  it('documents public routes under /api/v1 without instantiating providers; internal routes are excluded', async () => {
    const doc = await generateOpenApiDocument({
      module: RootModule,
      info: { title: 'T', description: 'D', version: '1' },
      modulePaths: [{ module: MountedModule, path: 'orgs/:orgId/m/mounted' }],
    });
    expect(instantiated).toEqual([]);
    expect(Object.keys(doc.paths).sort()).toEqual([
      '/api/v1/orgs/{orgId}/m/mounted/modules-mounted/x',
      '/api/v1/orgs/{orgId}/things',
      '/api/v1/orgs/{orgId}/things/{thingId}',
    ]);
    expect(doc.info).toMatchObject({ title: 'T', version: '1' });
  });

  it('declares every path template parameter (controller prefixes carry none by themselves)', async () => {
    const doc = await generateOpenApiDocument({
      module: RootModule,
      info: { title: 'T', description: 'D', version: '1' },
    });
    const params = doc.paths['/api/v1/orgs/{orgId}/things/{thingId}']?.get?.parameters ?? [];
    expect(params.map((p) => ('name' in p ? `${p.in}:${p.name}` : '')).sort()).toEqual(['path:orgId', 'path:thingId']);
  });
});
