import type { Metadata } from 'next';

import { SystemStatus } from '@/features/system-status/system-status';

export const metadata: Metadata = { title: 'System status' };

export default function StatusPage() {
  return (
    <section className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-semibold">System status</h1>
        <p className="text-[var(--color-text-muted)]">
          Readiness of each backend service, fetched through this site&apos;s same-origin API proxy.
        </p>
      </div>
      <SystemStatus />
    </section>
  );
}
