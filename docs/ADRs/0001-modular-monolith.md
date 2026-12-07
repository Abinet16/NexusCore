# ADR-0001: Modular monolith

- Status: **Superseded by [ADR-0012](./0012-three-service-architecture.md)** (2026-12-07, user decision) · Original date: 2026-12-05 · Deciders: System Architect, Orchestrator

## Context
NexusCore needs strong domain boundaries (identity, tenancy, authorization, billing, modules) but is built by a small agent team, needs transactional consistency across domains (e.g. payment success → invoice paid → subscription active → entitlements) and must avoid unnecessary microservices.

## Decision
Build one NestJS API process containing all 22 domain modules plus first-party plugin modules, and one worker process sharing the same domain code. Enforce boundaries in code: layered module graph (ARCHITECTURE §4.1), table ownership per module, exported services only, domain events for upward communication, lint/dependency-cruiser checks in CI.

## Consequences
+ Single deployable, ACID transactions across domains, simple local dev and debugging.
+ Boundaries make later extraction possible (billing or notifications could become services).
− Discipline required to keep boundaries; enforced by tooling and review.
− Whole API scales as one unit (acceptable for target load).

## Alternatives
Microservices (rejected: distributed transactions, ops cost, premature). Unstructured monolith (rejected: boundary erosion).
