/** RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 s) for tests — the same algorithm authenticator apps use. */
import { createHmac } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Decode(input: string): Buffer {
  let bits = '';
  for (const ch of input.replace(/=+$/, '').toUpperCase()) {
    const idx = BASE32.indexOf(ch);
    if (idx < 0) throw new Error(`invalid base32 character ${ch}`);
    bits += idx.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

/** Secret (base32) of an `otpauth://totp/...?secret=...` URI. */
export const secretFromUri = (uri: string): string => {
  const secret = new URL(uri).searchParams.get('secret');
  if (!secret) throw new Error('no secret in otpauth URI');
  return secret;
};

export function totp(secretBase32: string, at: number = Date.now(), period = 30, digits = 6): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / period)));
  const hmac = createHmac('sha1', base32Decode(secretBase32)).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0xf;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return code.toString().padStart(digits, '0');
}

/** Code for the current step that differs from `totp(secret)` (guaranteed wrong, still 6 digits). */
export const wrongCode = (secretBase32: string): string => {
  const right = new Set([-1, 0, 1].map((d) => totp(secretBase32, Date.now() + d * 30_000)));
  for (let n = 0; n < 1_000_000; n += 7919) {
    const candidate = n.toString().padStart(6, '0');
    if (!right.has(candidate)) return candidate;
  }
  throw new Error('unreachable');
};
