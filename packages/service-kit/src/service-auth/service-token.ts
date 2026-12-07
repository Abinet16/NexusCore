/**
 * Service tokens (ADR-0014, docs/SECURITY.md §3.10a): compact JWS, `alg: EdDSA` (Ed25519), claims
 * `iss`, `aud`, `iat`, `exp` (≤ 60 s after iat), `jti`, `scope`.
 *
 * Implemented on `node:crypto` (no JWT dependency): the format is fixed and tiny, and keeping the
 * verifier in-house lets us enforce the exact rules below without library defaults leaking in.
 *
 * Verification order (cheap structural checks first; the replay cache is only written after the
 * signature and all claims are valid, so forged tokens cannot burn jtis):
 *   1. 3 segments, header `{ alg: "EdDSA", kid }`, payload JSON
 *   2. `iss` is a known service with a trusted key for `kid`
 *   3. Ed25519 signature
 *   4. `aud` = this service
 *   5. `iat`/`exp`: exp > iat, exp − iat ≤ 60 s, not expired / not issued in the future (± 30 s leeway)
 *   6. `scope` ⊆ INTERNAL_SCOPE_MATRIX[iss][aud] (the caller may call this audience at all)
 *   7. `jti` not seen before (Redis SET NX EX 90)
 */
import { randomUUID, sign as edSign, verify as edVerify, type KeyObject } from 'node:crypto';

import {
  CACHE_TTL_SECONDS,
  INTERNAL_SCOPE_MATRIX,
  type InternalScope,
  SERVICE_NAMES,
  SERVICE_TOKEN_CLOCK_LEEWAY_SECONDS,
  SERVICE_TOKEN_MAX_TTL_SECONDS,
  type ServiceName,
  type ServiceTokenClaims,
} from '@nexuscore/contracts';

import { keyIdFor, type TrustedKeys } from './keys.js';
import type { ReplayStore } from './replay-store.js';

export type ServiceTokenFailure =
  | 'malformed'
  | 'unsupported_alg'
  | 'unknown_issuer'
  | 'unknown_key'
  | 'bad_signature'
  | 'wrong_audience'
  | 'expired'
  | 'not_yet_valid'
  | 'ttl_too_long'
  | 'scope_not_allowed'
  | 'replayed';

export class ServiceTokenError extends Error {
  constructor(readonly reason: ServiceTokenFailure) {
    super(`service token rejected: ${reason}`);
    this.name = 'ServiceTokenError';
  }
}

const b64url = (input: Buffer | string): string => Buffer.from(input).toString('base64url');
const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/** Scopes `iss` may use against `aud` (empty → the pair is not allowed at all). */
export function allowedScopes(iss: ServiceName, aud: ServiceName): readonly InternalScope[] | undefined {
  return INTERNAL_SCOPE_MATRIX[iss]?.[aud];
}

export interface SignOptions {
  aud: ServiceName;
  scope?: readonly InternalScope[];
  /** Seconds, 1..60 (default 30). */
  ttlSeconds?: number;
}

export class ServiceTokenSigner {
  readonly kid: string;

  constructor(
    readonly issuer: ServiceName,
    private readonly privateKey: KeyObject,
    options: { kid?: string; clock?: () => number } = {},
  ) {
    this.kid = options.kid ?? keyIdFor(privateKey);
    this.clock = options.clock ?? nowSeconds;
  }

  private readonly clock: () => number;

  sign(options: SignOptions): string {
    const scope = [...(options.scope ?? [])];
    const allowed = allowedScopes(this.issuer, options.aud);
    if (!allowed) throw new Error(`${this.issuer} is not permitted to call ${options.aud} (INTERNAL_SCOPE_MATRIX)`);
    const notAllowed = scope.filter((s) => !allowed.includes(s));
    if (notAllowed.length)
      throw new Error(`${this.issuer} → ${options.aud}: scope(s) not allowed: ${notAllowed.join(', ')}`);
    const ttl = options.ttlSeconds ?? 30;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > SERVICE_TOKEN_MAX_TTL_SECONDS) {
      throw new Error(`ttlSeconds must be an integer in 1..${SERVICE_TOKEN_MAX_TTL_SECONDS}`);
    }
    const iat = this.clock();
    const claims: ServiceTokenClaims = {
      iss: this.issuer,
      aud: options.aud,
      iat,
      exp: iat + ttl,
      jti: randomUUID(),
      scope,
    };
    return signClaims(claims, this.privateKey, this.kid);
  }
}

/** Low-level signing (also used by tests to craft expired/forged tokens). */
export function signClaims(
  claims: ServiceTokenClaims | Record<string, unknown>,
  privateKey: KeyObject,
  kid: string,
): string {
  const header = b64url(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid }));
  const payload = b64url(JSON.stringify(claims));
  const signature = edSign(null, Buffer.from(`${header}.${payload}`), privateKey);
  return `${header}.${payload}.${b64url(signature)}`;
}

export interface VerifiedServiceToken {
  claims: ServiceTokenClaims;
  kid: string;
}

export interface ServiceTokenVerifierOptions {
  audience: ServiceName;
  trustedKeys: TrustedKeys;
  replayStore: ReplayStore;
  clockLeewaySeconds?: number;
  clock?: () => number;
}

function parseJson(segment: string): Record<string, unknown> {
  const value: unknown = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('not an object');
  return value as Record<string, unknown>;
}

const isServiceName = (v: unknown): v is ServiceName =>
  typeof v === 'string' && (SERVICE_NAMES as readonly string[]).includes(v);

export class ServiceTokenVerifier {
  private readonly leeway: number;
  private readonly clock: () => number;

  constructor(private readonly options: ServiceTokenVerifierOptions) {
    this.leeway = options.clockLeewaySeconds ?? SERVICE_TOKEN_CLOCK_LEEWAY_SECONDS;
    this.clock = options.clock ?? nowSeconds;
  }

  get audience(): ServiceName {
    return this.options.audience;
  }

  /** Throws {@link ServiceTokenError}; on success the `jti` has been consumed. */
  async verify(token: string): Promise<VerifiedServiceToken> {
    const parts = token.split('.');
    if (parts.length !== 3 || parts.some((p) => !p || !/^[A-Za-z0-9_-]+$/.test(p)))
      throw new ServiceTokenError('malformed');
    const [headerB64, payloadB64, signatureB64] = parts as [string, string, string];

    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    try {
      header = parseJson(headerB64);
      payload = parseJson(payloadB64);
    } catch {
      throw new ServiceTokenError('malformed');
    }
    if (header.alg !== 'EdDSA') throw new ServiceTokenError('unsupported_alg');
    if (typeof header.kid !== 'string' || !header.kid) throw new ServiceTokenError('unknown_key');

    const { iss, aud, iat, exp, jti, scope } = payload;
    if (!isServiceName(iss)) throw new ServiceTokenError('unknown_issuer');
    const key = this.options.trustedKeys.get(iss)?.get(header.kid);
    if (!key) throw new ServiceTokenError('unknown_key');

    const valid = edVerify(
      null,
      Buffer.from(`${headerB64}.${payloadB64}`),
      key,
      Buffer.from(signatureB64, 'base64url'),
    );
    if (!valid) throw new ServiceTokenError('bad_signature');

    if (aud !== this.options.audience) throw new ServiceTokenError('wrong_audience');
    if (
      typeof iat !== 'number' ||
      typeof exp !== 'number' ||
      !Number.isInteger(iat) ||
      !Number.isInteger(exp) ||
      typeof jti !== 'string' ||
      jti.length < 16 ||
      jti.length > 128 ||
      !Array.isArray(scope) ||
      !scope.every((s): s is InternalScope => typeof s === 'string')
    ) {
      throw new ServiceTokenError('malformed');
    }
    if (exp <= iat || exp - iat > SERVICE_TOKEN_MAX_TTL_SECONDS) throw new ServiceTokenError('ttl_too_long');
    const now = this.clock();
    if (now > exp + this.leeway) throw new ServiceTokenError('expired');
    if (iat > now + this.leeway) throw new ServiceTokenError('not_yet_valid');

    const allowed = allowedScopes(iss, this.options.audience);
    if (!allowed || !scope.every((s) => allowed.includes(s))) throw new ServiceTokenError('scope_not_allowed');

    if (!(await this.options.replayStore.claim(jti, CACHE_TTL_SECONDS.serviceTokenJti))) {
      throw new ServiceTokenError('replayed');
    }
    return {
      claims: { iss, aud: this.options.audience, iat, exp, jti, scope: scope as InternalScope[] },
      kid: header.kid,
    };
  }
}
