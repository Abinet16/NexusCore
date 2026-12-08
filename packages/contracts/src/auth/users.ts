/**
 * User / profile contracts (docs/API-CONTRACTS.md §6.3, §6.16) and Better Auth session conventions
 * shared by core-api (writer) and billing-service (reader, AUTHORIZATION §10).
 */
import { z } from 'zod';

import type { MeResponse } from './context.js';

export type UserProfile = MeResponse['user'];

export const USER_NAME_MAX_LENGTH = 100;

/** PATCH /api/v1/me — at least one field; `image: null` clears it. Email/password changes go through Better Auth. */
export const updateProfileRequestSchema = z
  .strictObject({
    name: z.string().trim().min(1, 'is required').max(USER_NAME_MAX_LENGTH).optional(),
    image: z
      .url({ protocol: /^https$/ })
      .max(2048)
      .nullable()
      .optional(),
  })
  .refine((v) => v.name !== undefined || v.image !== undefined, 'at least one field is required');
export type UpdateProfileRequest = z.infer<typeof updateProfileRequestSchema>;

/** Platform-admin view of a user's account state (POST /admin/users/:userId/disable|enable). */
export interface AdminUserStatus {
  id: string;
  email: string;
  disabledAt: string | null;
  /** Sessions deleted by this command (disable only). */
  revokedSessions?: number;
}

/**
 * Better Auth cookie names (prefix `better-auth`): `__Secure-` variant when secure cookies are on.
 * The cookie value is `<token>.<signature>`; services identify a session by SHA-256 of `<token>`
 * (`REDIS_KEYS.revokedSession`).
 */
export const SESSION_COOKIE_NAMES = ['__Secure-better-auth.session_token', 'better-auth.session_token'] as const;
