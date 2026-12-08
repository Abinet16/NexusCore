/**
 * Better Auth browser client (API-CONTRACTS §6.2: the UI uses `better-auth/react` for `/api/auth/*`).
 * Same origin: the base URL resolves to `/api/auth` on the web origin and Next.js rewrites it to core-api
 * (ARCHITECTURE §6.1); the session lives only in the HttpOnly cookie set by the server.
 */
import { createAuthClient } from 'better-auth/react';

export const authClient = createAuthClient({ basePath: '/api/auth' });

export type AuthClient = typeof authClient;
