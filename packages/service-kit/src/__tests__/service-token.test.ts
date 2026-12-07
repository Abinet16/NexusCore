import { randomUUID } from 'node:crypto';

import { parseTrustedKeys, ServiceKeyError, parsePrivateKey } from '../service-auth/keys.js';
import { MemoryReplayStore } from '../service-auth/replay-store.js';
import {
  ServiceTokenError,
  ServiceTokenSigner,
  ServiceTokenVerifier,
  signClaims,
} from '../service-auth/service-token.js';
import { makeKey, trustedKeysJson } from './helpers.js';

const billingKey = makeKey();
const workerKey = makeKey();
const coreKey = makeKey();
const now = () => Math.floor(Date.now() / 1000);

/** core-api's verifier trusting billing-service and worker. */
function coreVerifier(replayStore = new MemoryReplayStore()) {
  return new ServiceTokenVerifier({
    audience: 'core-api',
    trustedKeys: parseTrustedKeys(trustedKeysJson({ 'billing-service': billingKey, worker: workerKey })),
    replayStore,
  });
}

const billingSigner = new ServiceTokenSigner('billing-service', billingKey.privateKey);

async function rejection(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ServiceTokenError) return error.reason;
    throw error;
  }
  throw new Error('expected rejection');
}

describe('service tokens (ADR-0014)', () => {
  it('accepts a valid token and returns its claims', async () => {
    const token = billingSigner.sign({ aud: 'core-api', scope: ['authz:resolve'] });
    const { claims, kid } = await coreVerifier().verify(token);
    expect(kid).toBe(billingKey.kid);
    expect(claims).toMatchObject({ iss: 'billing-service', aud: 'core-api', scope: ['authz:resolve'] });
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(60);
  });

  it('accepts a token without scopes (ping) for an allowed caller pair', async () => {
    await expect(coreVerifier().verify(billingSigner.sign({ aud: 'core-api' }))).resolves.toBeDefined();
  });

  it('rejects an expired token (beyond 30 s leeway)', async () => {
    const iat = now() - 120;
    const token = signClaims(
      { iss: 'billing-service', aud: 'core-api', iat, exp: iat + 60, jti: randomUUID(), scope: [] },
      billingKey.privateKey,
      billingKey.kid,
    );
    expect(await rejection(coreVerifier().verify(token))).toBe('expired');
  });

  it('tolerates clock skew within the leeway', async () => {
    const iat = now() - 70; // exp = now - 10 < now, but within 30 s leeway
    const token = signClaims(
      { iss: 'billing-service', aud: 'core-api', iat, exp: iat + 60, jti: randomUUID(), scope: [] },
      billingKey.privateKey,
      billingKey.kid,
    );
    await expect(coreVerifier().verify(token)).resolves.toBeDefined();
  });

  it('rejects a token issued in the future and one with TTL > 60 s', async () => {
    const future = now() + 120;
    const t1 = signClaims(
      { iss: 'billing-service', aud: 'core-api', iat: future, exp: future + 30, jti: randomUUID(), scope: [] },
      billingKey.privateKey,
      billingKey.kid,
    );
    expect(await rejection(coreVerifier().verify(t1))).toBe('not_yet_valid');
    const t2 = signClaims(
      { iss: 'billing-service', aud: 'core-api', iat: now(), exp: now() + 3600, jti: randomUUID(), scope: [] },
      billingKey.privateKey,
      billingKey.kid,
    );
    expect(await rejection(coreVerifier().verify(t2))).toBe('ttl_too_long');
  });

  it('rejects a token for another audience', async () => {
    const coreSigner = new ServiceTokenSigner('core-api', coreKey.privateKey);
    const billingVerifierTrustingCore = new ServiceTokenVerifier({
      audience: 'billing-service',
      trustedKeys: parseTrustedKeys(trustedKeysJson({ 'billing-service': billingKey })),
      replayStore: new MemoryReplayStore(),
    });
    // billing-service signs for core-api; presented to billing-service itself
    const token = billingSigner.sign({ aud: 'core-api' });
    expect(await rejection(billingVerifierTrustingCore.verify(token))).toBe('wrong_audience');
    expect(coreSigner.sign({ aud: 'billing-service' })).toBeTruthy();
  });

  it('rejects a replayed token (same jti)', async () => {
    const verifier = coreVerifier();
    const token = billingSigner.sign({ aud: 'core-api' });
    await verifier.verify(token);
    expect(await rejection(verifier.verify(token))).toBe('replayed');
  });

  it('rejects scopes outside INTERNAL_SCOPE_MATRIX[iss][aud]', async () => {
    // billing-service may not use entitlements:read against core-api (that is core → billing)
    const token = signClaims(
      {
        iss: 'billing-service',
        aud: 'core-api',
        iat: now(),
        exp: now() + 30,
        jti: randomUUID(),
        scope: ['entitlements:read'],
      },
      billingKey.privateKey,
      billingKey.kid,
    );
    expect(await rejection(coreVerifier().verify(token))).toBe('scope_not_allowed');
    // worker may only use organizations:read on core-api
    const workerToken = signClaims(
      { iss: 'worker', aud: 'core-api', iat: now(), exp: now() + 30, jti: randomUUID(), scope: ['authz:resolve'] },
      workerKey.privateKey,
      workerKey.kid,
    );
    expect(await rejection(coreVerifier().verify(workerToken))).toBe('scope_not_allowed');
  });

  it('signer refuses scopes/audiences outside the matrix', () => {
    expect(() => billingSigner.sign({ aud: 'core-api', scope: ['accounts:write'] })).toThrow(/not allowed/);
    expect(() => billingSigner.sign({ aud: 'worker' })).toThrow(/not permitted/);
    expect(() => billingSigner.sign({ aud: 'core-api', ttlSeconds: 61 })).toThrow(/ttlSeconds/);
  });

  it('rejects a forged token (right kid, wrong key) and an unknown kid', async () => {
    const attacker = makeKey();
    const forged = signClaims(
      { iss: 'billing-service', aud: 'core-api', iat: now(), exp: now() + 30, jti: randomUUID(), scope: [] },
      attacker.privateKey,
      billingKey.kid,
    );
    expect(await rejection(coreVerifier().verify(forged))).toBe('bad_signature');
    const unknownKid = new ServiceTokenSigner('billing-service', attacker.privateKey).sign({ aud: 'core-api' });
    expect(await rejection(coreVerifier().verify(unknownKid))).toBe('unknown_key');
  });

  it('rejects a tampered payload', async () => {
    const token = billingSigner.sign({ aud: 'core-api', scope: [] });
    const [h, , s] = token.split('.');
    const payload = Buffer.from(
      JSON.stringify({
        iss: 'billing-service',
        aud: 'core-api',
        iat: now(),
        exp: now() + 30,
        jti: randomUUID(),
        scope: ['authz:resolve'],
      }),
    ).toString('base64url');
    expect(await rejection(coreVerifier().verify(`${h}.${payload}.${s}`))).toBe('bad_signature');
  });

  it('rejects untrusted issuers, non-EdDSA algs and malformed tokens', async () => {
    const coreSigned = new ServiceTokenSigner('core-api', coreKey.privateKey).sign({ aud: 'billing-service' });
    // core-api is not a trusted issuer at core-api
    const [, p] = coreSigned.split('.');
    expect(await rejection(coreVerifier().verify(coreSigned))).toBe('unknown_key');
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', kid: billingKey.kid })).toString('base64url')}.${p}.AAAA`;
    expect(await rejection(coreVerifier().verify(none))).toBe('unsupported_alg');
    expect(await rejection(coreVerifier().verify('abc'))).toBe('malformed');
    expect(await rejection(coreVerifier().verify('a.b.c'))).toBe('malformed');
  });

  it('does not consume the jti of a token that fails verification', async () => {
    const store = new MemoryReplayStore();
    const jti = randomUUID();
    const bad = signClaims(
      { iss: 'billing-service', aud: 'core-api', iat: now(), exp: now() + 30, jti, scope: ['accounts:write'] },
      billingKey.privateKey,
      billingKey.kid,
    );
    await rejection(coreVerifier(store).verify(bad));
    expect(await store.claim(jti, 10)).toBe(true);
  });

  it('parses keys strictly', () => {
    expect(() => parsePrivateKey('nope')).toThrow(ServiceKeyError);
    expect(() => parseTrustedKeys('{"evil":{}}')).toThrow(/unknown issuer/);
    expect(() => parseTrustedKeys('not json')).toThrow(/valid JSON/);
    // escaped newlines (single-line .env values) are accepted
    expect(parsePrivateKey(billingKey.privatePem.replace(/\n/g, '\\n')).asymmetricKeyType).toBe('ed25519');
  });
});
