'use client';

import { type EmailOnlyForm, emailOnlyFormSchema } from '@nexuscore/contracts';
import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Typography } from 'antd';

import { errorMessage } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';

import { authApi } from './auth-api';

const SENT = 'If the account exists and is not verified yet, a new verification link is on its way.';

/**
 * Resends the verification email. With a known `email` it is a single button; otherwise it asks for the
 * address. The response is deliberately generic (no account enumeration, SECURITY §3.1).
 */
export function ResendVerification({
  email,
  compact = false,
  next,
}: {
  email?: string | null;
  compact?: boolean;
  /** Safe path to continue to after verification (kept in the new link's callback). */
  next?: string | null;
}) {
  const resend = useMutation({ mutationFn: (address: string) => authApi.resendVerification(address, next) });
  const [form] = Form.useForm<EmailOnlyForm>();

  if (resend.isSuccess) {
    return <Typography.Text role="status">{SENT}</Typography.Text>;
  }

  const error = resend.isError ? (
    <Alert type="error" showIcon role="alert" title={errorMessage(resend.error)} className="!mb-2" />
  ) : null;

  if (email && emailOnlyFormSchema.shape.email.safeParse(email).success) {
    return (
      <div className="flex flex-col items-start gap-2">
        {error}
        <Button
          type={compact ? 'link' : 'default'}
          className={compact ? '!p-0' : ''}
          loading={resend.isPending}
          onClick={() => resend.mutate(email)}
        >
          Resend verification email
        </Button>
      </div>
    );
  }

  return (
    <div>
      {error}
      <Form<EmailOnlyForm>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => resend.mutate(values.email)}
        aria-label="Resend verification email"
      >
        <Form.Item name="email" label="Email" rules={[zodRule(emailOnlyFormSchema.shape.email, 'Email')]}>
          <Input type="email" autoComplete="email" />
        </Form.Item>
        <Button htmlType="submit" loading={resend.isPending} block>
          Resend verification email
        </Button>
      </Form>
    </div>
  );
}
