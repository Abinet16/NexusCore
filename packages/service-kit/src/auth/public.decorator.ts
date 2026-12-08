import { SetMetadata } from '@nestjs/common';

/**
 * Metadata key read by session guards (core-api `SessionGuard`, billing-service `PrincipalGuard`):
 * routes/controllers marked `@Public()` skip end-user authentication. Everything else is
 * default-deny (AUTHORIZATION §1.3). Internal (`/internal/v1`) controllers are `@Public()` for the
 * end-user guard and protected by `ServiceTokenGuard` instead.
 */
export const IS_PUBLIC_KEY = 'nexuscore:is-public';

export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
