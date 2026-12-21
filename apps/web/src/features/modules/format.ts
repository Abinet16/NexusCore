import type { ModuleInstallationStatus } from '@nexuscore/contracts';

import type { BlockedReason } from './api';

export function blockedReasonText(reason: BlockedReason): string {
  switch (reason.code) {
    case 'FEATURE_MISSING':
      return `Your plan does not include the “${reason.feature}” feature.`;
    case 'DEPENDENCY_NOT_ACTIVE':
      return `Requires the module “${reason.module}” (${reason.range}) to be installed and active.`;
    case 'ENTITLEMENTS_UNAVAILABLE':
      return 'Your plan could not be checked right now. Try again shortly.';
    case 'ALREADY_INSTALLED':
      return 'Already installed in this organization.';
  }
}

export const STATUS_LABEL: Record<ModuleInstallationStatus, string> = {
  installing: 'Installing',
  active: 'Active',
  inactive: 'Disabled',
  failed: 'Install failed',
  uninstalling: 'Uninstalling',
  uninstalled: 'Uninstalled',
};

export const STATUS_COLOR: Record<ModuleInstallationStatus, string> = {
  installing: 'processing',
  active: 'success',
  inactive: 'default',
  failed: 'error',
  uninstalling: 'processing',
  uninstalled: 'default',
};
