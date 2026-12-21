import Link from 'next/link';
import type { ReactNode } from 'react';

/** Public (marketing) shell: header + content + footer. Server component (no AntD needed). */
export function PublicShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>
      <header className="border-b border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
          <Link href="/" className="text-lg font-semibold text-[var(--color-brand)]">
            NexusCore
          </Link>
          <nav className="flex items-center gap-4 text-sm text-[var(--color-text-muted)] sm:gap-6">
            <Link href="/pricing" className="hover:text-[var(--color-text)]">
              Pricing
            </Link>
            <Link href="/status" className="hover:text-[var(--color-text)]">
              System status
            </Link>
            <Link href="/login" className="hover:text-[var(--color-text)]">
              Sign in
            </Link>
            <Link
              href="/register"
              className="rounded-[var(--radius-md)] bg-[var(--color-brand)] px-3 py-1.5 font-medium text-white hover:bg-[var(--color-brand-hover)]"
            >
              Get started
            </Link>
          </nav>
        </div>
      </header>
      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-6xl flex-1 px-4 py-10 sm:px-6">
        {children}
      </main>
      <footer className="border-t border-[var(--color-border)] py-6 text-center text-xs text-[var(--color-text-muted)]">
        © NexusCore
      </footer>
    </div>
  );
}
