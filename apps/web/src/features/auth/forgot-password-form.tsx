'use client';

import { type EmailOnlyForm, emailOnlyFormSchema } from '@nexuscore/contracts';
import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Result, Typography } from 'antd';
import Link from 'next/link';

import { errorMessage } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';

import { authApi } from './auth-api';

/** Requests a reset link. The confirmation is identical whether or not the account exists (SECURITY §3.1). */
export function ForgotPasswordForm() {
  const [form] = Form.useForm<EmailOnlyForm>();
  const request = useMutation({ mutationFn: (email: string) => authApi.requestPasswordReset(email) });

  if (request.isSuccess) {
    return (
      <Result
        status="info"
        title="Check your inbox"
        subTitle="If an account exists for this email, we sent a link to reset the password. The link expires in 60 minutes."
        extra={
          <Link href="/login" className="text-[var(--color-brand)] hover:underline">
            Back to sign in
          </Link>
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Typography.Title level={1} className="!mb-1 !text-2xl">
          Reset your password
        </Typography.Title>
        <Typography.Text type="secondary">Enter your email and we&apos;ll send you a reset link.</Typography.Text>
      </div>
      {request.isError ? <Alert type="error" showIcon role="alert" title={errorMessage(request.error)} /> : null}
      <Form<EmailOnlyForm>
        form={form}
        layout="vertical"
        requiredMark={false}
        disabled={request.isPending}
        aria-label="Reset password"
        onFinish={(values) => request.mutate(values.email.trim().toLowerCase())}
      >
        <Form.Item name="email" label="Email" rules={[zodRule(emailOnlyFormSchema.shape.email, 'Email')]}>
          <Input type="email" autoComplete="email" inputMode="email" autoFocus />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={request.isPending}>
          Send reset link
        </Button>
      </Form>
      <Link href="/login" className="text-center text-[var(--color-brand)] hover:underline">
        Back to sign in
      </Link>
    </div>
  );
}
