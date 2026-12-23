import type { EntitlementSnapshot, ModuleManifest, NavigationItem } from '@nexuscore/contracts';

const byOrder = (a: NavigationItem, b: NavigationItem) =>
  (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER);

/**
 * Navigation of ACTIVE modules for one caller: items are namespaced (`<moduleKey>:<itemKey>`), paths are
 * relative to `/o/[orgSlug]` (`/m/<moduleKey>/...`), filtered by the caller's org-wide permissions (ALL required)
 * and enabled features (skipped when the snapshot is unknown), ordered by `order` within each module.
 */
export function composeModuleNavigation(
  active: readonly ModuleManifest[],
  permissions: ReadonlySet<string>,
  snapshot: EntitlementSnapshot | null,
): NavigationItem[] {
  const visible = (item: NavigationItem): boolean =>
    (item.requiredPermissions ?? []).every((p) => permissions.has(p)) &&
    (snapshot === null || (item.requiredFeatures ?? []).every((f) => snapshot.features[f]?.enabled === true));

  const build = (moduleKey: string, items: readonly NavigationItem[], base: string): NavigationItem[] =>
    [...items]
      .filter(visible)
      .sort(byOrder)
      .map((item) => {
        const { children, ...rest } = item;
        const kids = children ? build(moduleKey, children, base) : [];
        return {
          ...rest,
          key: `${moduleKey}:${item.key}`,
          path: `${base}${item.path.startsWith('/') ? '' : '/'}${item.path}`,
          ...(kids.length ? { children: kids } : {}),
        };
      });

  return active.flatMap((m) => build(m.id, m.navigation, `/m/${m.id}`));
}
