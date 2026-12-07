import Link from 'next/link';

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="text-[var(--color-text-muted)]">The page you are looking for does not exist.</p>
      <Link className="text-[var(--color-brand)] hover:underline" href="/">
        Back to home
      </Link>
    </main>
  );
}
