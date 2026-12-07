import Link from 'next/link';
import type { ReactNode } from 'react';

/** Public (marketing) shell: header + content + footer. Server component (no AntD needed). */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-6">
          <Link href="/" className="text-lg font-semibold text-[var(--color-brand)]">
            NexusCore
          </Link>
          <nav className="flex gap-6 text-sm text-[var(--color-text-muted)]">
            <Link href="/status" className="hover:text-[var(--color-text)]">
              System status
            </Link>
          </nav>
        </div>
      </header>
      <main className="mx-auto w-full max-w-6xl flex-1 px-6 py-10">{children}</main>
      <footer className="border-t border-[var(--color-border)] py-6 text-center text-xs text-[var(--color-text-muted)]">
        © NexusCore
      </footer>
    </div>
  );
}
