/**
 * Invitation token security (AUTHORIZATION §1.4): 32 random bytes, base64url, sent only in the email link;
 * the database stores only the SHA-256 (`token_hash`). Lookups go by hash (unique index), so the raw token
 * is never compared or stored server-side.
 */
import { createHash, randomBytes } from 'node:crypto';

export const generateInvitationToken = (): string => randomBytes(32).toString('base64url');

export const hashInvitationToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** `jane.doe@example.com` → `j***@example.com` (preview page; no full address to token holders). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '***';
  return `${email[0]}***${email.slice(at)}`;
}

export const invitationExpiry = (ttlDays: number, now = new Date()): Date =>
  new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
