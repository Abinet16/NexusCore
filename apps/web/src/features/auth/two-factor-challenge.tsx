'use client';

import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Typography } from 'antd';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { authApi } from './auth-api';

/**
 * Second step of sign-in (P11-4): the password was accepted but the account has 2FA, so no session exists yet.
 * A 6-digit authenticator code — or a single-use backup code — completes the sign-in.
 */
export function TwoFactorChallenge({ onVerified, onCancel }: { onVerified: () => void; onCancel: () => void }) {
  const [useBackup, setUseBackup] = useState(false);
  const verify = useMutation({
    mutationFn: ({ code }: { code: string }) =>
      useBackup ? authApi.twoFactorVerifyBackupCode(code.trim()) : authApi.twoFactorVerifyTotp(code.trim()),
    onSuccess: onVerified,
  });

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Typography.Title level={1} className="!mb-1 !text-2xl">
          Two-factor authentication
        </Typography.Title>
        <Typography.Text type="secondary">
          {useBackup
            ? 'Enter one of your backup codes. Each code works once.'
            : 'Enter the 6-digit code from your authenticator app.'}
        </Typography.Text>
      </div>
      {verify.isError ? <Alert type="error" showIcon role="alert" title={errorMessage(verify.error)} /> : null}
      <Form
        layout="vertical"
        requiredMark={false}
        onFinish={(values: { code: string }) => verify.mutate(values)}
        disabled={verify.isPending || verify.isSuccess}
        aria-label="Two-factor verification"
      >
        <Form.Item
          name="code"
          label={useBackup ? 'Backup code' : 'Authentication code'}
          rules={[{ required: true, message: 'Enter the code' }]}
        >
          <Input
            key={useBackup ? 'backup' : 'totp'}
            autoComplete="one-time-code"
            inputMode={useBackup ? 'text' : 'numeric'}
            maxLength={useBackup ? 16 : 6}
            autoFocus
          />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={verify.isPending || verify.isSuccess}>
          Verify
        </Button>
      </Form>
      <div className="flex justify-between">
        <Button type="link" className="!px-0" onClick={() => setUseBackup((v) => !v)}>
          {useBackup ? 'Use authenticator app' : 'Use a backup code'}
        </Button>
        <Button type="link" className="!px-0" onClick={onCancel}>
          Back to sign in
        </Button>
      </div>
    </div>
  );
}
