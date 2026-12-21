import type { ModuleContext } from '@nexuscore/plugin-sdk';

import type { RequestTenant } from '../auth/auth.types.js';

/** Request tenant behind a {@link ModuleContext} created by ModuleActiveGuard (lets PLUGIN_AUTHZ reuse the request's authz version). */
const tenants = new WeakMap<ModuleContext, RequestTenant>();

export const bindTenant = (ctx: ModuleContext, tenant: RequestTenant): void => void tenants.set(ctx, tenant);
export const tenantOf = (ctx: ModuleContext): RequestTenant | undefined => tenants.get(ctx);

export type ModuleRequest = { moduleContext?: ModuleContext };

/** Route-handler parameter: the {@link ModuleContext} of the current module request — defined in the SDK so module packages can use it. */
export { CurrentModuleContext } from '@nexuscore/plugin-sdk/server';
