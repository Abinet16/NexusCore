/**
 * Ed25519 key handling for service tokens (ADR-0014).
 *
 *   SERVICE_PRIVATE_KEY   PKCS#8 PEM of this service's Ed25519 key (newlines may be written as "\n").
 *   SERVICE_KEY_ID        optional `kid`; defaults to the public-key fingerprint (see {@link keyIdFor}).
 *   SERVICE_TRUSTED_KEYS  JSON `{ "<iss>": { "<kid>": "<SPKI PEM>" } }` — public keys of permitted callers.
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';

import { SERVICE_NAMES, type ServiceName } from '@nexuscore/contracts';

export class ServiceKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ServiceKeyError';
  }
}

/** Accepts real newlines or escaped `\n` sequences (single-line .env values). */
export const normalizePem = (pem: string): string => pem.replace(/\\n/g, '\n').trim();

export function parsePrivateKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey(normalizePem(pem));
  } catch {
    throw new ServiceKeyError('SERVICE_PRIVATE_KEY is not a valid PEM private key');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new ServiceKeyError('SERVICE_PRIVATE_KEY must be an Ed25519 key');
  return key;
}

export function parsePublicKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPublicKey(normalizePem(pem));
  } catch {
    throw new ServiceKeyError('trusted key is not a valid PEM public key');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new ServiceKeyError('trusted keys must be Ed25519 keys');
  return key;
}

/** `kid` = first 16 chars of base64url(SHA-256(SPKI DER)) — stable, rotation-friendly, non-secret. */
export function keyIdFor(key: KeyObject): string {
  const publicKey = key.type === 'private' ? createPublicKey(key) : key;
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('base64url').slice(0, 16);
}

export type TrustedKeys = ReadonlyMap<ServiceName, ReadonlyMap<string, KeyObject>>;

/** Parses `SERVICE_TRUSTED_KEYS` (JSON string or object). Unknown issuers are rejected. */
export function parseTrustedKeys(input: string | Record<string, Record<string, string>>): TrustedKeys {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input.trim() || '{}');
    } catch {
      throw new ServiceKeyError('SERVICE_TRUSTED_KEYS must be valid JSON');
    }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new ServiceKeyError('SERVICE_TRUSTED_KEYS must be an object { iss: { kid: pem } }');
  }
  const result = new Map<ServiceName, Map<string, KeyObject>>();
  for (const [iss, keys] of Object.entries(raw)) {
    if (!(SERVICE_NAMES as readonly string[]).includes(iss)) {
      throw new ServiceKeyError(`SERVICE_TRUSTED_KEYS: unknown issuer "${iss}"`);
    }
    if (typeof keys !== 'object' || keys === null)
      throw new ServiceKeyError(`SERVICE_TRUSTED_KEYS.${iss} must be an object`);
    const byKid = new Map<string, KeyObject>();
    for (const [kid, pem] of Object.entries(keys as Record<string, unknown>)) {
      if (typeof pem !== 'string') throw new ServiceKeyError(`SERVICE_TRUSTED_KEYS.${iss}.${kid} must be a PEM string`);
      byKid.set(kid, parsePublicKey(pem));
    }
    result.set(iss as ServiceName, byKid);
  }
  return result;
}
