'use client';

import {
  PASSWORD_MIN_LENGTH,
  type ResetPasswordForm as ResetValues,
  resetPasswordFormSchema,
} from '@nexuscore/contracts';
import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Result, Typography } from 'antd';
import Link from 'next/link';

import { errorMessage } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';

import { authApi } from './auth-api';

type Values = ResetValues & { confirmPassword: string };

function InvalidLink() {
  return (
    <Result
      status="error"
      title="This reset link is invalid or has expired"
      subTitle="Request a new link to reset your password."
      extra={
        <Button type="primary" href="/forgot-password">
          Request a new link
        </Button>
      }
    />
  );
}

/**
 * `/reset-password?token=…` (Better Auth redirects here from the email link; `?error=INVALID_TOKEN` when
 * the link is invalid or expired). A successful reset ends every other session (SECURITY §3.1).
 */
export function ResetPasswordForm({ token, error }: { token?: string | null; error?: string | null }) {
  const [form] = Form.useForm<Values>();
  const reset = useMutation({
    mutationFn: (newPassword: string) => authApi.resetPassword(token!, newPassword),
  });

  if (error || !token) return <InvalidLink />;

  if (reset.isSuccess) {
    return (
      <Result
        status="success"
        title="Password updated"
        subTitle="Your password has been changed and other sessions were signed out."
        extra={
          <Button type="primary" href="/login">
            Sign in
          </Button>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Typography.Title level={1} className="!mb-1 !text-2xl">
          Choose a new password
        </Typography.Title>
        <Typography.Text type="secondary">At least {PASSWORD_MIN_LENGTH} characters.</Typography.Text>
      </div>
      {reset.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={errorMessage(reset.error)}
          description={
            <Link href="/forgot-password" className="text-[var(--color-brand)] hover:underline">
              Request a new link
            </Link>
          }
        />
      ) : null}
      <Form<Values>
        form={form}
        layout="vertical"
        requiredMark={false}
        disabled={reset.isPending}
        aria-label="Choose a new password"
        onFinish={(values) => reset.mutate(values.newPassword)}
      >
        <Form.Item
          name="newPassword"
          label="New password"
          hasFeedback
          rules={[zodRule(resetPasswordFormSchema.shape.newPassword, 'Password')]}
        >
          <Input.Password autoComplete="new-password" autoFocus />
        </Form.Item>
        <Form.Item
          name="confirmPassword"
          label="Confirm new password"
          dependencies={['newPassword']}
          hasFeedback
          rules={[
            { required: true, message: 'Confirm your password' },
            ({ getFieldValue }) => ({
              validator: async (_rule, value: unknown) => {
                if (value && value !== getFieldValue('newPassword')) throw new Error('The passwords do not match');
              },
            }),
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={reset.isPending}>
          Update password
        </Button>
      </Form>
    </div>
  );
}
