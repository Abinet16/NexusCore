import type { Metadata } from 'next';

import { VerifyEmailStatus } from '@/features/auth/verify-email-status';

export const metadata: Metadata = { title: 'Verify email' };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

/** "Check your inbox" after sign-up, and landing page of the verification link (`callbackURL`). */
export default async function VerifyEmailPage({ searchParams }: PageProps<'/verify-email'>) {
  const params = await searchParams;
  return (
    <VerifyEmailStatus
      status={first(params.status)}
      error={first(params.error)}
      email={first(params.email)}
      next={first(params.next)}
    />
  );
}
