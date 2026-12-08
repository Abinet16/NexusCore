'use client';

import type { PermissionDefinition } from '@nexuscore/contracts';
import { Checkbox, Tag, Tooltip, Typography } from 'antd';
import { useId, useMemo } from 'react';

import { permissionNamespace } from '../authorization/format';

export interface PermissionGroup {
  /** Catalog group (e.g. "Members"); module permissions are grouped by their module key. */
  name: string;
  namespaces: string[];
  permissions: PermissionDefinition[];
}

/** Catalog → groups (catalog order of first appearance; permissions sorted by key inside a group). */
export function groupPermissions(catalog: readonly PermissionDefinition[]): PermissionGroup[] {
  const groups = new Map<string, PermissionDefinition[]>();
  for (const permission of catalog) {
    const name = permission.moduleKey ? `${permission.group} (${permission.moduleKey})` : permission.group;
    groups.set(name, [...(groups.get(name) ?? []), permission]);
  }
  return [...groups].map(([name, permissions]) => ({
    name,
    namespaces: [...new Set(permissions.map((p) => permissionNamespace(p.key)))],
    permissions: [...permissions].sort((a, b) => a.key.localeCompare(b.key)),
  }));
}

/**
 * Permission matrix editor, grouped by namespace / catalog group, with a select-all per group.
 * `grantable` (the editor's own effective permissions) marks keys the editor may not add — adding them would
 * be refused with 422 PRIVILEGE_ESCALATION; removing a key is always possible.
 */
export function PermissionMatrix({
  catalog,
  value,
  onChange,
  readOnly = false,
  grantable,
}: {
  catalog: readonly PermissionDefinition[];
  value: readonly string[];
  onChange?: (keys: string[]) => void;
  readOnly?: boolean;
  grantable?: readonly string[];
}) {
  const baseId = useId();
  const groups = useMemo(() => groupPermissions(catalog), [catalog]);
  const selected = new Set(value);
  const canAdd = (key: string) => !grantable || grantable.includes(key);

  const set = (keys: string[], on: boolean) => {
    const next = new Set(selected);
    for (const key of keys) {
      if (on && canAdd(key)) next.add(key);
      if (!on) next.delete(key);
    }
    onChange?.([...next].sort());
  };

  return (
    <div className="flex flex-col gap-3" role="group" aria-label="Permissions">
      {groups.map((group, index) => {
        const keys = group.permissions.map((p) => p.key);
        const count = keys.filter((k) => selected.has(k)).length;
        const headingId = `${baseId}-g${index}`;
        return (
          <section
            key={group.name}
            aria-labelledby={headingId}
            className="rounded-[var(--radius-md,8px)] border border-[var(--color-border)] p-3"
          >
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <Typography.Text strong id={headingId}>
                {group.name}{' '}
                {group.namespaces.map((ns) => (
                  <Tag key={ns} className="!ms-1 font-mono text-xs">
                    {ns}.*
                  </Tag>
                ))}
              </Typography.Text>
              {readOnly ? (
                <Typography.Text type="secondary" className="text-xs">
                  {count}/{keys.length}
                </Typography.Text>
              ) : (
                <Checkbox
                  checked={count === keys.length}
                  indeterminate={count > 0 && count < keys.length}
                  onChange={(e) => set(keys, e.target.checked)}
                  aria-label={`Select all ${group.name} permissions`}
                >
                  All ({count}/{keys.length})
                </Checkbox>
              )}
            </div>
            <div className="grid gap-1 sm:grid-cols-2">
              {group.permissions.map((permission) => {
                const checked = selected.has(permission.key);
                const blocked = !checked && !canAdd(permission.key);
                const box = (
                  <Checkbox
                    checked={checked}
                    disabled={readOnly || blocked}
                    onChange={(e) => set([permission.key], e.target.checked)}
                    aria-label={permission.key}
                  >
                    <span className="flex flex-col">
                      <code className="text-xs">{permission.key}</code>
                      <span className="text-xs text-[var(--color-text-muted)]">{permission.description}</span>
                    </span>
                  </Checkbox>
                );
                return (
                  <div key={permission.key}>
                    {blocked && !readOnly ? (
                      <Tooltip title="You cannot grant a permission you do not hold yourself.">{box}</Tooltip>
                    ) : (
                      box
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
