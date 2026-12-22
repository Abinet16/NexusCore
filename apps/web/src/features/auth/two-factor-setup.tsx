'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Form, Input, QRCode, Typography } from 'antd';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';
import { queryKeys } from '@/lib/query-keys';

import { useMe } from '../organizations/api';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { authApi } from './auth-api';

const secretOf = (uri: string) => new URL(uri).searchParams.get('secret') ?? '';

function BackupCodes({ codes, onDone }: { codes: string[]; onDone?: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <Alert
        type="warning"
        showIcon
        title="Save your backup codes"
        description="Each code works once if you lose your authenticator. They are shown only now and cannot be viewed again."
      />
      <ul aria-label="Backup codes" className="m-0 grid list-none grid-cols-2 gap-2 p-0 font-mono">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      {onDone ? (
        <Button type="primary" onClick={onDone}>
          I have saved my backup codes
        </Button>
      ) : null}
    </div>
  );
}

function Enroll({ onDone }: { onDone: () => void }) {
  const [enrollment, setEnrollment] = useState<{ totpURI: string; backupCodes: string[] } | null>(null);
  const [verified, setVerified] = useState(false);
  const start = useMutation({
    mutationFn: ({ password }: { password: string }) => authApi.twoFactorEnable(password),
    onSuccess: (data) => setEnrollment(data),
  });
  const verify = useMutation({
    mutationFn: ({ code }: { code: string }) => authApi.twoFactorVerifyTotp(code.trim()),
    onSuccess: () => setVerified(true),
  });

  if (verified && enrollment) return <BackupCodes codes={enrollment.backupCodes} onDone={onDone} />;

  if (!enrollment)
    return (
      <Form
        layout="vertical"
        requiredMark={false}
        onFinish={(v: { password: string }) => start.mutate(v)}
        aria-label="Start two-factor setup"
      >
        <Typography.Paragraph type="secondary">
          Protect your account with an authenticator app (Google Authenticator, 1Password, Authy…). Confirm your
          password to begin.
        </Typography.Paragraph>
        {start.isError ? (
          <Alert className="!mb-4" type="error" showIcon role="alert" title={errorMessage(start.error)} />
        ) : null}
        <Form.Item
          name="password"
          label="Current password"
          rules={[{ required: true, message: 'Enter your password' }]}
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={start.isPending}>
          Set up authenticator app
        </Button>
      </Form>
    );

  return (
    <div className="flex flex-col gap-4">
      <Typography.Paragraph>
        Scan this QR code with your authenticator app, then enter the 6-digit code it shows.
      </Typography.Paragraph>
      <QRCode type="svg" value={enrollment.totpURI} aria-label="Authenticator QR code" />
      <Typography.Paragraph type="secondary" className="!mb-0">
        Can&apos;t scan? Enter this key manually:{' '}
        <Typography.Text code copyable>
          {secretOf(enrollment.totpURI)}
        </Typography.Text>
      </Typography.Paragraph>
      {verify.isError ? <Alert type="error" showIcon role="alert" title={errorMessage(verify.error)} /> : null}
      <Form
        layout="vertical"
        requiredMark={false}
        onFinish={(v: { code: string }) => verify.mutate(v)}
        aria-label="Confirm authenticator code"
      >
        <Form.Item name="code" label="Authentication code" rules={[{ required: true, message: 'Enter the code' }]}>
          <Input autoComplete="one-time-code" inputMode="numeric" maxLength={6} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={verify.isPending}>
          Verify and enable
        </Button>
      </Form>
    </div>
  );
}

function Manage() {
  const [codes, setCodes] = useState<string[] | null>(null);
  const queryClient = useQueryClient();
  const regenerate = useMutation({
    mutationFn: ({ password }: { password: string }) => authApi.twoFactorRegenerateBackupCodes(password),
    onSuccess: (data) => setCodes(data?.backupCodes ?? null),
  });
  const disable = useMutation({
    mutationFn: ({ password, code }: { password: string; code: string }) =>
      authApi.twoFactorDisable(password, code.trim()),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: queryKeys.me.profile() }),
  });

  return (
    <div className="flex flex-col gap-6">
      <Alert type="success" showIcon title="Two-factor authentication is on" />
      {codes ? <BackupCodes codes={codes} onDone={() => setCodes(null)} /> : null}
      <section aria-labelledby="tf-regen">
        <Typography.Title level={5} id="tf-regen">
          Backup codes
        </Typography.Title>
        {regenerate.isError ? (
          <Alert className="!mb-4" type="error" showIcon role="alert" title={errorMessage(regenerate.error)} />
        ) : null}
        <Form
          layout="inline"
          onFinish={(v: { password: string }) => regenerate.mutate(v)}
          aria-label="Regenerate backup codes"
        >
          <Form.Item name="password" label="Password" rules={[{ required: true, message: 'Enter your password' }]}>
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Button htmlType="submit" loading={regenerate.isPending}>
            Generate new backup codes
          </Button>
        </Form>
      </section>
      <section aria-labelledby="tf-disable">
        <Typography.Title level={5} id="tf-disable">
          Turn off two-factor authentication
        </Typography.Title>
        {disable.isError ? (
          <Alert className="!mb-4" type="error" showIcon role="alert" title={errorMessage(disable.error)} />
        ) : null}
        <Form
          layout="vertical"
          requiredMark={false}
          onFinish={(v: { password: string; code: string }) => disable.mutate(v)}
          aria-label="Disable two-factor authentication"
        >
          <Form.Item
            name="password"
            label="Current password"
            rules={[{ required: true, message: 'Enter your password' }]}
          >
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Form.Item
            name="code"
            label="Authentication or backup code"
            rules={[{ required: true, message: 'Enter a code' }]}
          >
            <Input autoComplete="one-time-code" maxLength={16} />
          </Form.Item>
          <Button danger htmlType="submit" loading={disable.isPending}>
            Disable two-factor authentication
          </Button>
        </Form>
      </section>
    </div>
  );
}

/**
 * Enrollment / management of TOTP 2FA (P11-4) for the signed-in user — used by the account settings and by the
 * enforcement prompts. `onEnabled` runs once the user has verified a code and acknowledged the backup codes.
 */
export function TwoFactorSetup({ onEnabled }: { onEnabled?: () => void }) {
  const me = useMe();
  const queryClient = useQueryClient();
  if (me.isPending) return <LoadingSkeleton label="Loading two-factor status…" />;
  if (me.isError) return <QueryError error={me.error} retry={() => void me.refetch()} />;
  if (me.data.twoFactorEnabled) return <Manage />;
  return (
    <Enroll
      onDone={() => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.me.profile() });
        onEnabled?.();
      }}
    />
  );
}
