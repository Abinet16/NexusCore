import Link from 'next/link';
import type { ReactNode } from 'react';

/** Auth pages shell (login, register, password recovery, email verification, invitations). */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-8 sm:p-6">
      <div className="w-full max-w-md rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-6 shadow-sm sm:p-8">
        <div className="mb-6 text-center">
          <Link href="/" className="text-xl font-semibold text-[var(--color-brand)]">
            NexusCore
          </Link>
        </div>
        {children}
      </div>
    </main>
  );
}
