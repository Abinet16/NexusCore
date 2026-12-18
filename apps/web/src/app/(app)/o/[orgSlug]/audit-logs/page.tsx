import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import type { Metadata } from 'next';

import { RequirePermission } from '@/features/authorization/require-permission';
import { AuditLogsPage } from '@/features/audit/audit-logs-page';

export const metadata: Metadata = { title: 'Audit log' };

export default function OrganizationAuditLogsPageRoute() {
  return (
    <RequirePermission permission={CORE_PERMISSIONS.AUDIT_READ}>
      <AuditLogsPage />
    </RequirePermission>
  );
}
