import type { ReactNode } from 'react';

import { AuthShell } from '@/components/shells/auth-shell';

/** Route group for login, register, forgot/reset password, verify email, invitations (Phase 3). */
export default function AuthLayout({ children }: { children: ReactNode }) {
  return <AuthShell>{children}</AuthShell>;
}
