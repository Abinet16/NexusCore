import Link from 'next/link';

/** Placeholder landing page (marketing content arrives with Phase 9). */
export default function HomePage() {
  return (
    <section className="flex flex-col items-start gap-4">
      <h1 className="text-3xl font-semibold">NexusCore</h1>
      <p className="max-w-2xl text-[var(--color-text-muted)]">
        Multi-tenant SaaS foundation: organizations, role-based access, subscriptions and modules.
      </p>
      <Link className="text-[var(--color-brand)] hover:underline" href="/status">
        View system status →
      </Link>
    </section>
  );
}
