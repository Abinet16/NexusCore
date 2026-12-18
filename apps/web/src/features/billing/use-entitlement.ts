'use client';

import { useWorkspace } from '../workspace/workspace-context';

/**
 * Feature flag state from the workspace entitlement snapshot: `unknown` when no snapshot is available
 * (UIs then rely on the API answering 403 `ENTITLEMENT_REQUIRED`).
 */
export function useEntitlement(featureKey: string): 'enabled' | 'disabled' | 'unknown' {
  const snapshot = useWorkspace({ optional: true })?.context.entitlements;
  if (!snapshot) return 'unknown';
  return snapshot.features[featureKey]?.enabled ? 'enabled' : 'disabled';
}
