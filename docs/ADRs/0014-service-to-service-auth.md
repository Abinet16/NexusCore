# ADR-0014: Internal REST with signed short-lived service tokens (mTLS-ready)

- Status: Accepted (2026-12-07) · Related: ADR-0012

## Decision
- Internal endpoints live under `/internal/v1/*` on a **separate listener port** (core-api `:4100`, billing-service `:4200`), never routed by the public load balancer or the Next.js rewrites.
- Every internal call carries `Authorization: Service <JWT>`: EdDSA (Ed25519) signed, claims `iss` (calling service), `aud` (target service), `iat`, `exp` (≤ 60 s), `jti`, `scope` (e.g. `authz:resolve`, `entitlements:read`), `traceparent` propagated as a header (not in the token). Each service holds its own private key and the public keys of permitted callers (config); keys rotate via `kid`.
- Receivers verify signature, `aud`, `exp`, allowed `iss`→`scope` matrix; `jti` replay cache in Redis for 60 s.
- Transport: HTTP inside the private network for local/dev; TLS with optional mTLS (client certs) enabled by config in staging/prod (`INTERNAL_TLS_*`). The token check remains even with mTLS (defence in depth).
- Client: `InternalHttpClient` in `@nexuscore/service-kit` — timeouts (core→billing 800 ms, billing→core 500 ms), 1 retry on idempotent GET/resolve, circuit breaker (opens after 5 failures/10 s, half-open after 15 s).

## End-user requests to billing-service
billing-service never trusts identity headers from the edge. It forwards the user's session cookie to core-api `POST /internal/v1/authz/resolve`, which validates the Better Auth session and returns the principal (user, platform role, membership, compiled permission set, `authzVersion`). Results are cached in Redis keyed by `(sessionTokenHash, orgId, authzVersion, userVersion)`; core-api writes the current version keys on every change, so revocation is immediate (AUTHORIZATION §10).

## Consequences
+ No shared secrets between services; compromised network position alone is insufficient.
− Key management and clock sync required; mitigated by short TTLs with 30 s leeway.
