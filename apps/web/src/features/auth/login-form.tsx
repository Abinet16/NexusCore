'use client';

import { AUTH_ERROR_CODES, type SignInForm, signInFormSchema } from '@nexuscore/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Typography } from 'antd';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { errorMessage, isAuthErrorCode } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';
import { readLastOrganization } from '@/lib/last-organization';
import { registrationNextPath } from '@/lib/safe-redirect';

import { myOrganizationsQueryOptions } from '../organizations/api';
import { resolvePostLoginPath } from '../session/post-login';
import { authApi } from './auth-api';
import { ResendVerification } from './resend-verification';

/** Email + password sign-in; afterwards → `?next=`, the last workspace, or the organization picker. */
export function LoginForm({ next, notice }: { next?: string | null; notice?: string | null }) {
  const [form] = Form.useForm<SignInForm>();
  const router = useRouter();
  const queryClient = useQueryClient();

  const signIn = useMutation({
    mutationFn: async (values: SignInForm) => {
      await authApi.signIn(values);
      // a different user may have used this tab before: never reuse their cached data
      queryClient.clear();
      let organizations = null;
      try {
        organizations = await queryClient.fetchQuery(myOrganizationsQueryOptions());
      } catch {
        // the picker page shows the error and retries
      }
      return resolvePostLoginPath({ next: next ?? null, organizations, lastOrganizationSlug: readLastOrganization() });
    },
    onSuccess: (path) => {
      router.replace(path);
      router.refresh();
    },
  });

  const unverified = isAuthErrorCode(signIn.error, AUTH_ERROR_CODES.EMAIL_NOT_VERIFIED);

  return (
    <div className="flex flex-col gap-4">
      <div>
        <Typography.Title level={1} className="!mb-1 !text-2xl">
          Sign in
        </Typography.Title>
        <Typography.Text type="secondary">Welcome back. Sign in to your workspace.</Typography.Text>
      </div>
      {notice ? <Alert type="success" showIcon title={notice} /> : null}
      {signIn.isError ? (
        <Alert
          type={unverified ? 'warning' : 'error'}
          showIcon
          role="alert"
          title={errorMessage(signIn.error)}
          description={
            unverified ? <ResendVerification email={signIn.variables?.email.trim() ?? null} compact /> : undefined
          }
        />
      ) : null}
      <Form<SignInForm>
        form={form}
        layout="vertical"
        requiredMark={false}
        onFinish={(values) => signIn.mutate(values)}
        disabled={signIn.isPending || signIn.isSuccess}
        aria-label="Sign in"
      >
        <Form.Item name="email" label="Email" rules={[zodRule(signInFormSchema.shape.email, 'Email')]}>
          <Input type="email" autoComplete="email" inputMode="email" autoFocus />
        </Form.Item>
        <Form.Item
          name="password"
          label="Password"
          rules={[zodRule(signInFormSchema.shape.password, 'Password')]}
          extra={
            <Link href="/forgot-password" className="text-[var(--color-brand)] hover:underline">
              Forgot password?
            </Link>
          }
        >
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Button type="primary" htmlType="submit" block loading={signIn.isPending || signIn.isSuccess}>
          Sign in
        </Button>
      </Form>
      <Typography.Text type="secondary" className="text-center">
        New to NexusCore?{' '}
        <Link
          href={
            registrationNextPath(next)
              ? `/register?next=${encodeURIComponent(registrationNextPath(next)!)}`
              : '/register'
          }
          className="text-[var(--color-brand)] hover:underline"
        >
          Create an account
        </Link>
      </Typography.Text>
    </div>
  );
}
