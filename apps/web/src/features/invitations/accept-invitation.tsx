'use client';

import { RBAC_RULES } from '@nexuscore/contracts';
import { Alert, Button, Descriptions, Result, Typography } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { ApiError } from '@/lib/api-client';
import { apiErrorRule, errorMessage, isApiErrorCode } from '@/lib/error-messages';
import { rememberLastOrganization } from '@/lib/last-organization';
import { loginPath } from '@/lib/safe-redirect';

import { formatDateTime } from '../authorization/format';
import { OrganizationAvatar } from '../organizations/organization-avatar';
import { useMe } from '../organizations/api';
import { ORGANIZATION_PICKER_PATH, workspacePath } from '../session/post-login';
import { useSignOut } from '../session/use-session-actions';
import { useAcceptInvitation, useDeclineInvitation, useInvitationPreview } from './api';

export const invitationPath = (token: string) => `/invitations/${encodeURIComponent(token)}`;

function Invalid() {
  return (
    <Result
      status="warning"
      title="This invitation is no longer valid"
      subTitle="It may have expired, been revoked, already been used, or replaced by a newer invitation. Ask the person who invited you to send a new one."
      extra={
        <Link href={ORGANIZATION_PICKER_PATH} className="text-[var(--color-brand)] hover:underline">
          Go to your organizations
        </Link>
      }
    />
  );
}

/**
 * Public invitation page (`/invitations/[token]`, the link of the invitation email — AUTHORIZATION §1.4):
 * preview (organization, inviter, masked email, expiry), then
 *   * anonymous → sign in or create an account; both come back here (`?next=`, also through the
 *     email-verification link);
 *   * signed in → accept (→ the new workspace) or decline. Acceptance requires a verified session whose
 *     email matches the invitation (403 `invitation_email_mismatch` → sign in with the invited address).
 */
export function AcceptInvitation({ token }: { token: string }) {
  const router = useRouter();
  const here = invitationPath(token);
  const preview = useInvitationPreview(token);
  const me = useMe();
  const accept = useAcceptInvitation(token);
  const decline = useDeclineInvitation(token);
  const { signOut, pending: signingOut } = useSignOut();

  if (preview.isPending) return <LoadingSkeleton avatar paragraph={{ rows: 4 }} />;
  if (isApiErrorCode(preview.error, 'INVITATION_EXPIRED') || isApiErrorCode(accept.error, 'INVITATION_EXPIRED')) {
    return <Invalid />;
  }
  if (preview.isError) {
    return (
      <Alert
        type="error"
        showIcon
        role="alert"
        title={errorMessage(preview.error)}
        action={
          <Button size="small" onClick={() => void preview.refetch()}>
            Retry
          </Button>
        }
      />
    );
  }

  if (decline.isSuccess) {
    return (
      <Result
        status="info"
        title="Invitation declined"
        subTitle={`You will not join ${preview.data.organization.name}.`}
        extra={
          <Link href={ORGANIZATION_PICKER_PATH} className="text-[var(--color-brand)] hover:underline">
            Go to your organizations
          </Link>
        }
      />
    );
  }

  const invitation = preview.data;
  const anonymous = me.error instanceof ApiError && me.error.status === 401;
  const user = me.data?.user;
  const rule = apiErrorRule(accept.error) ?? apiErrorRule(decline.error);
  const mismatch = rule === RBAC_RULES.INVITATION_EMAIL_MISMATCH;
  const alreadyMember = rule === RBAC_RULES.ALREADY_MEMBER;
  const actionError = accept.error ?? decline.error;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col items-center gap-3 text-center">
        <OrganizationAvatar name={invitation.organization.name} logoUrl={invitation.organization.logoUrl} />
        <Typography.Title level={1} className="!mb-0 !text-2xl">
          Join {invitation.organization.name}
        </Typography.Title>
        <Typography.Text type="secondary">
          {invitation.inviterName} invited you to join {invitation.organization.name} on NexusCore.
        </Typography.Text>
      </div>

      <Descriptions
        size="small"
        column={1}
        bordered
        items={[
          { key: 'email', label: 'Invited email', children: invitation.email },
          { key: 'expires', label: 'Expires', children: formatDateTime(invitation.expiresAt) },
        ]}
      />

      {me.isPending ? <LoadingSkeleton paragraph={{ rows: 1 }} title={false} /> : null}

      {anonymous ? (
        <div className="flex flex-col gap-3">
          <Typography.Text>Sign in or create an account with the invited email address to accept.</Typography.Text>
          <Button type="primary" block href={loginPath(here)}>
            Sign in to accept
          </Button>
          <Button block href={`/register?next=${encodeURIComponent(here)}`}>
            Create an account
          </Button>
        </div>
      ) : null}

      {me.isError && !anonymous ? <QueryError error={me.error} retry={() => void me.refetch()} /> : null}

      {user ? (
        <div className="flex flex-col gap-3">
          <Typography.Text>
            Signed in as <Typography.Text strong>{user.name}</Typography.Text> ({user.email}).
          </Typography.Text>

          {actionError && mismatch ? (
            <Alert
              type="warning"
              showIcon
              role="alert"
              title="This invitation was sent to a different email address"
              description={`It was sent to ${invitation.email}. Sign out and sign in (or create an account) with that address to accept it.`}
              action={
                <Button size="small" loading={signingOut} onClick={() => void signOut(loginPath(here))}>
                  Switch account
                </Button>
              }
            />
          ) : null}
          {actionError && alreadyMember ? (
            <Alert
              type="info"
              showIcon
              role="status"
              title={`You are already a member of ${invitation.organization.name}.`}
              action={
                <Button size="small" href={ORGANIZATION_PICKER_PATH}>
                  Open
                </Button>
              }
            />
          ) : null}
          {actionError && !mismatch && !alreadyMember ? (
            <Alert type="error" showIcon role="alert" title={errorMessage(actionError)} />
          ) : null}

          <div className="flex flex-col gap-3 sm:flex-row">
            <Button
              type="primary"
              block
              loading={accept.isPending || accept.isSuccess}
              disabled={decline.isPending}
              onClick={() =>
                accept.mutate(undefined, {
                  onSuccess: ({ organization }) => {
                    rememberLastOrganization(organization.slug);
                    router.replace(workspacePath(organization.slug));
                  },
                })
              }
            >
              Accept invitation
            </Button>
            <Button
              block
              loading={decline.isPending}
              disabled={accept.isPending || accept.isSuccess}
              onClick={() => decline.mutate()}
            >
              Decline
            </Button>
          </div>
          <Button type="link" size="small" loading={signingOut} onClick={() => void signOut(loginPath(here))}>
            Not you? Sign in with another account
          </Button>
        </div>
      ) : null}
    </div>
  );
}
