import type { ReactNode } from 'react';

/** Auth pages shell (login, register, password recovery, invitations — Phase 3). */
export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-6">
      <div className="w-full max-w-md rounded-[var(--radius-lg)] border border-[var(--color-border)] bg-[var(--color-surface)] p-8 shadow-sm">
        <div className="mb-6 text-center text-xl font-semibold text-[var(--color-brand)]">NexusCore</div>
        {children}
      </div>
    </div>
  );
}
