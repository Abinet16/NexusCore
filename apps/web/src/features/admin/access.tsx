'use client';

import type { PlatformRole } from '@nexuscore/contracts';
import { Alert, Button, Result, Spin } from 'antd';
import { useQueryClient } from '@tanstack/react-query';
import { createContext, type ReactNode, useContext, useMemo } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { TwoFactorRequired } from '../auth/two-factor-required';
import { useMe } from '../organizations/api';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';

export interface PlatformAccess {
  role: Exclude<PlatformRole, 'user'>;
  /** PLATFORM_ADMIN only: support is read-only (the API enforces it as well). */
  canManage: boolean;
}

export const PlatformAccessContext = createContext<PlatformAccess | null>(null);

/** Platform role of the signed-in user. Only available below {@link RequirePlatformRole}. */
export function usePlatformAccess(): PlatformAccess {
  const access = useContext(PlatformAccessContext);
  if (!access) throw new Error('usePlatformAccess must be used inside <RequirePlatformRole>');
  return access;
}

export const accessForRole = (role: PlatformRole): PlatformAccess | null =>
  role === 'user' ? null : { role, canManage: role === 'platform_admin' };

/**
 * Gate of the whole `/admin/**` area. The platform role comes from `GET /me`; ordinary users get a 403
 * result and none of the admin pages (or their queries) mount. UX only — every admin API call is
 * authorized by platform role on the server.
 */
export function RequirePlatformRole({ children }: { children: ReactNode }) {
  const me = useMe();
  const queryClient = useQueryClient();
  const redirecting = useRedirectWhenUnauthenticated(me.error);
  const access = useMemo(() => (me.data ? accessForRole(me.data.platformRole) : null), [me.data]);

  if (me.isPending || redirecting)
    return (
      <div className="flex min-h-64 items-center justify-center">
        <Spin size="large" description="Checking access…" />
      </div>
    );
  if (me.isError)
    return (
      <Alert
        type="error"
        showIcon
        role="alert"
        title={errorMessage(me.error)}
        action={
          <Button size="small" onClick={() => void me.refetch()}>
            Retry
          </Button>
        }
      />
    );
  if (!access)
    return (
      <Result
        status="403"
        title="No access"
        subTitle="Platform administration is only available to platform staff."
        extra={<Button href="/select-organization">Back to your organizations</Button>}
      />
    );
  // platform roles must use 2FA (P11-4): enrollment prompt instead of pages whose API calls would answer 403
  if (!me.data?.twoFactorEnabled)
    return <TwoFactorRequired reason="platform_role" onEnabled={() => void queryClient.invalidateQueries()} />;
  return <PlatformAccessContext.Provider value={access}>{children}</PlatformAccessContext.Provider>;
}
