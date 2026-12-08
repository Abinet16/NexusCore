'use client';

import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';

import { ApiError } from '@/lib/api-client';
import { loginPath } from '@/lib/safe-redirect';

import { authApi } from '../auth/auth-api';

/**
 * Signs out (Better Auth revokes the session server-side), drops every cached query of the previous user
 * and returns to the login page (or `redirectTo`, e.g. `/login?next=…`). Navigation happens even if the
 * session had already ended.
 */
export function useSignOut() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const signOut = useCallback(
    async (redirectTo = '/login') => {
      setPending(true);
      try {
        await authApi.signOut();
      } catch {
        // already signed out / session expired — the cookie is gone or invalid either way
      } finally {
        queryClient.clear();
        router.replace(redirectTo);
        router.refresh();
      }
    },
    [queryClient, router],
  );
  return { signOut, pending };
}

/** Sends the user to the login page (with `?next=` back here) when an API call reports 401. */
export function useRedirectWhenUnauthenticated(error: unknown) {
  const router = useRouter();
  const pathname = usePathname();
  const unauthenticated = error instanceof ApiError && error.status === 401;
  useEffect(() => {
    if (unauthenticated) router.replace(loginPath(pathname));
  }, [unauthenticated, pathname, router]);
  return unauthenticated;
}
