/**
 * `@nexuscore/billing-service/domain` — the billing domain library imported by the worker
 * (ARCHITECTURE §4.1, §5.3). Only this entry point is exported from the package.
 */
export * from './domain/billing-domain.module.js';
export { ORG_PROVISIONING_CONSUMER } from './modules/accounts/events/org-provisioning.handler.js';
