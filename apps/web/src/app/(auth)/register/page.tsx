import type { Metadata } from 'next';

import { RegisterForm } from '@/features/auth/register-form';

export const metadata: Metadata = { title: 'Create account' };

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

export default async function RegisterPage({ searchParams }: PageProps<'/register'>) {
  const params = await searchParams;
  return <RegisterForm next={first(params.next)} />;
}
