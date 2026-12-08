import type { Metadata } from 'next';

import { ResetPasswordForm } from '@/features/auth/reset-password-form';

export const metadata: Metadata = { title: 'Reset password', referrer: 'no-referrer' };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

/** Better Auth redirects here from the reset link with `?token=…` or `?error=INVALID_TOKEN`. */
export default async function ResetPasswordPage({ searchParams }: PageProps<'/reset-password'>) {
  const params = await searchParams;
  return <ResetPasswordForm token={first(params.token)} error={first(params.error)} />;
}
