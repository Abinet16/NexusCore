'use client';

import { AUTH_ERROR_CODES } from '@nexuscore/contracts';
import { Button, Result, Typography } from 'antd';
import Link from 'next/link';

import { loginPath, safeNextPath } from '@/lib/safe-redirect';

import { ORGANIZATION_PICKER_PATH } from '../session/post-login';
import { ResendVerification } from './resend-verification';

const LINK_ERRORS: Record<string, string> = {
  [AUTH_ERROR_CODES.TOKEN_EXPIRED]: 'This verification link has expired.',
  [AUTH_ERROR_CODES.INVALID_TOKEN]: 'This verification link is invalid or has already been used.',
  [AUTH_ERROR_CODES.USER_NOT_FOUND]: 'This verification link is invalid or has already been used.',
};

/**
 * `/verify-email`:
 *   * `?status=verified` — landing page of the email link (Better Auth verified the email and signed in);
 *   * `?error=<code>`    — the link was rejected (expired / invalid) → resend;
 *   * otherwise          — "check your inbox" after sign-up (`?email=` pre-fills the resend action).
 * A safe `?next=` (e.g. `/invitations/<token>`) is where "Continue" leads and is kept in resent links.
 */
export function VerifyEmailStatus({
  status,
  error,
  email,
  next,
}: {
  status?: string | null;
  error?: string | null;
  email?: string | null;
  next?: string | null;
}) {
  const safeNext = safeNextPath(next);
  const signIn = loginPath(safeNext);
  if (error) {
    return (
      <Result
        status="error"
        title="We couldn't verify your email"
        subTitle={LINK_ERRORS[error] ?? 'This verification link is invalid or has already been used.'}
        extra={
          <div className="mx-auto flex max-w-sm flex-col gap-3 text-left">
            <ResendVerification email={email ?? null} next={safeNext} />
            <Link href={signIn} className="text-center text-[var(--color-brand)] hover:underline">
              Back to sign in
            </Link>
          </div>
        }
      />
    );
  }

  if (status === 'verified') {
    return (
      <Result
        status="success"
        title="Email verified"
        subTitle="Your email address is confirmed and you are signed in."
        extra={
          <Button type="primary" href={safeNext ?? ORGANIZATION_PICKER_PATH}>
            Continue
          </Button>
        }
      />
    );
  }

  return (
    <Result
      status="info"
      title="Check your inbox"
      subTitle={
        <span>
          We sent a verification link to{' '}
          {email ? <Typography.Text strong>{email}</Typography.Text> : 'your email address'}. Open it to activate your
          account. The link expires in 60 minutes.
        </span>
      }
      extra={
        <div className="mx-auto flex max-w-sm flex-col gap-3 text-left">
          <Typography.Text type="secondary">
            Didn&apos;t get it? Check your spam folder or send it again.
          </Typography.Text>
          <ResendVerification email={email ?? null} next={safeNext} />
          <Link href={signIn} className="text-center text-[var(--color-brand)] hover:underline">
            Back to sign in
          </Link>
        </div>
      }
    />
  );
}
