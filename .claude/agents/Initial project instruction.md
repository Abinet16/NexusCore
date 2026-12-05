We are officially starting development of NexusCore.

Your first responsibility is to establish the complete technical foundation.

Do not immediately generate large amounts of application code.

Coordinate with the System Architect and all specialized agents.

Complete the following tasks:

1. Review the NexusCore product requirements.
2. Finalize the MVP scope.
3. Identify architectural risks and missing requirements.
4. Create the system architecture.
5. Create the database ERD.
6. Define the Prisma schema.
7. Define the NestJS module structure.
8. Define the Next.js application structure.
9. Define shared TypeScript contracts.
10. Design the multi-tenant architecture.
11. Define the authentication and RBAC model.
12. Design the subscription and entitlement engine.
13. Define payment provider interfaces.
14. Design the plugin manifest and installation lifecycle.
15. Define API endpoints.
16. Establish security requirements.
17. Create the implementation backlog.
18. Assign ownership to each agent.
19. Identify dependencies and integration milestones.

Create these documents:

- docs/PRD.md
- docs/ARCHITECTURE.md
- docs/DATABASE.md
- docs/ERD.md
- docs/API-CONTRACTS.md
- docs/MULTI-TENANCY.md
- docs/AUTHORIZATION.md
- docs/BILLING.md
- docs/PLUGIN-ARCHITECTURE.md
- docs/SECURITY.md
- docs/DEVELOPMENT-ROADMAP.md

After the architecture is reviewed and approved, initialize the monorepo and start Week 1 implementation.

Maintain a single source of truth for architecture, database models, API contracts, and shared interfaces.

Do not allow agents to create conflicting implementations.

Report actual progress, test results, blockers, and completed deliverables.

The objective is to build a reusable, production-oriented enterprise SaaS platform, not merely a demonstration dashboard.