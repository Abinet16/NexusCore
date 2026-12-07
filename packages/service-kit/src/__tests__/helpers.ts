import { generateKeyPairSync, type KeyObject } from 'node:crypto';

import type { ServiceName } from '@nexuscore/contracts';

import { keyIdFor } from '../service-auth/keys.js';

export interface TestKey {
  privateKey: KeyObject;
  publicPem: string;
  privatePem: string;
  kid: string;
}

export function makeKey(): TestKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey,
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    kid: keyIdFor(privateKey),
  };
}

export function trustedKeysJson(keys: Partial<Record<ServiceName, TestKey>>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(keys).map(([iss, k]) => [iss, { [k!.kid]: k!.publicPem }])));
}
