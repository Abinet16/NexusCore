'use client';

import { PASSWORD_MIN_LENGTH, type SignUpForm, signUpFormSchema } from '@nexuscore/contracts';
import { useMutation } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { errorMessage } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';
import { loginPath, safeNextPath } from '@/lib/safe-redirect';

import { authApi } from './auth-api';

type RegisterValues = SignUpForm & { confirmPassword: string };

/**
 * Sign-up (email + password). Verification is required before sign-in (SECURITY §3.1). A safe `next`
 * (e.g. an invitation page) is carried through the verification link and back to sign-in.
 */
export function RegisterForm({ next }: { next?: string | null } = {}) {
  const safeNext = safeNextPath(next);
  const [form] = Form.useForm<RegisterValues>();
  const router = useRouter();

  const signUp = useMutation({
    mutationFn: (values: SignUpForm) => authApi.signUp(values, safeNext),
    onSuccess: (_data, values) => {
      const params = new URLSearchParams({ email: values.email, ...(safeNext ? { next: safeNext } : {}) });
      router.push(`/verify-email?${params.toString()}`);
    },
  });

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Typography.Title level={1} className="!mb-1 !text-2xl">
          Create your account
        </Typography.Title>
        <Typography.Text type="secondary">Start with a free workspace for your team.</Typography.Text>
      </div>
      {signUp.isError ? <Alert type="error" showIcon role="alert" title={errorMessage(signUp.error)} /> : null}
      <Form<RegisterValues>
        form={form}
        layout="vertical"
        requiredMark={false}
        disabled={signUp.isPending || signUp.isSuccess}
        aria-label="Create account"
        onFinish={({ name, email, password }) =>
          signUp.mutate({ name: name.trim(), email: email.trim().toLowerCase(), password })
        }
      >
        <Form.Item name="name" label="Full name" rules={[zodRule(signUpFormSchema.shape.name, 'Name')]}>
          <Input autoComplete="name" autoFocus />
        </Form.Item>
        <Form.Item name="email" label="Work email" rules={[zodRule(signUpFormSchema.shape.email, 'Email')]}>
          <Input type="email" autoComplete="email" inputMode="email" />
        </Form.Item>
        <Form.Item
          name="password"
          label="Password"
          extra={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          rules={[zodRule(signUpFormSchema.shape.password, 'Password')]}
          hasFeedback
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirmPassword"
          label="Confirm password"
          dependencies={['password']}
          hasFeedback
          rules={[
            { required: true, message: 'Confirm your password' },
            ({ getFieldValue }) => ({
              validator: async (_rule, value: unknown) => {
                if (value && value !== getFieldValue('password')) throw new Error('The passwords do not match');
              },
            }),
          ]}
        >
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={signUp.isPending || signUp.isSuccess}>
          Create account
        </Button>
      </Form>
      <Typography.Text type="secondary" className="text-center">
        Already have an account?{' '}
        <Link href={loginPath(safeNext)} className="text-[var(--color-brand)] hover:underline">
          Sign in
        </Link>
      </Typography.Text>
    </div>
  );
}
