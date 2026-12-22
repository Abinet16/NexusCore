'use client';

import { Result } from 'antd';

import { TwoFactorSetup } from './two-factor-setup';

/**
 * Shown instead of the platform administration / organization workspace while the API answers
 * 403 TWO_FACTOR_REQUIRED (P11-4). Enrollment happens right here; `onEnabled` re-runs the blocked queries.
 */
export function TwoFactorRequired({
  reason,
  onEnabled,
}: {
  reason: 'platform_role' | 'organization';
  onEnabled: () => void;
}) {
  return (
    <div className="mx-auto flex max-w-xl flex-col items-center p-6">
      <Result
        status="warning"
        title="Two-factor authentication required"
        subTitle={
          reason === 'platform_role'
            ? 'Platform staff must protect their account with two-factor authentication before using platform administration.'
            : 'This organization requires two-factor authentication. Set it up to continue.'
        }
      />
      <div className="w-full">
        <TwoFactorSetup onEnabled={onEnabled} />
      </div>
    </div>
  );
}
