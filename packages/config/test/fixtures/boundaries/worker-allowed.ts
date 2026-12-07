// FIXTURE — allowed imports for worker: domain libraries, contracts, infra kits. Must PASS lint.
import { BillingDomainModule } from '@nexuscore/billing-service/domain';
import { EVENT_SUBSCRIPTIONS } from '@nexuscore/contracts';
import { CoreDomainModule } from '@nexuscore/core-api/domain';
import { consumeOnce } from '@nexuscore/service-kit';

export const modules = [CoreDomainModule, BillingDomainModule, consumeOnce, EVENT_SUBSCRIPTIONS];
