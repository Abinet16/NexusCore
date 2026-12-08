import Link from 'next/link';
import type { ReactNode } from 'react';

import { UserMenu } from '@/features/session/user-menu';

/** Signed-in pages outside a workspace (organization picker, account): brand header + user menu. */
export function AccountShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="text-lg font-semibold text-[var(--color-brand)]">
            NexusCore
          </Link>
          <UserMenu />
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
