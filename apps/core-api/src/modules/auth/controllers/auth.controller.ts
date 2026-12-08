/**
 * Mounts the Better Auth handler at `/api/auth/*` (outside the `/api/v1` prefix; API-CONTRACTS §6.2).
 * Better Auth owns these endpoints (sign-up/in/out, verification, password reset, session list/revoke)
 * and their response format; it is documented by Better Auth, so the controller is excluded from Swagger.
 */
import { All, Controller, Inject, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '@nexuscore/service-kit';
import { toNodeHandler } from 'better-auth/node';
import type { Request, Response } from 'express';

import { BETTER_AUTH, type BetterAuthInstance } from '../infrastructure/better-auth.adapter.js';

export const AUTH_ROUTE_PREFIX_EXCLUDE = 'api/auth/{*path}';

@ApiExcludeController()
@Public()
@Controller('api/auth')
export class AuthController {
  private readonly handler: ReturnType<typeof toNodeHandler>;

  constructor(@Inject(BETTER_AUTH) auth: BetterAuthInstance) {
    this.handler = toNodeHandler(auth);
  }

  @All('{*path}')
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    await this.handler(req, res);
  }
}
