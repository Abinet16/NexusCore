import type { Metadata } from 'next';

import { ModuleHost } from '@/features/modules/module-host';

export const metadata: Metadata = { title: 'Module' };

/** Module route host: `/o/:orgSlug/m/:moduleKey/**` (module UIs plug in via `MODULE_VIEWS`, Phase 10). */
export default async function OrganizationModulePage({
  params,
}: PageProps<'/o/[orgSlug]/m/[moduleKey]/[[...path]]'>) {
  const { moduleKey, path } = await params;
  return <ModuleHost moduleKey={moduleKey} path={path ?? []} />;
}
