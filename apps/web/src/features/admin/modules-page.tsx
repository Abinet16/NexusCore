'use client';

import { ADMIN_MODULE_STATUSES, type AdminUpdateModuleRequest } from '@nexuscore/contracts';
import { App, Card, Radio, Table, type TableProps, Tag } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';

import { errorMessage } from '@/lib/error-messages';

import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { usePlatformAccess } from './access';
import { AdminPageHeader } from './admin-ui';
import { type AdminModuleSummary, useAdminModules, useSetModuleStatus } from './api';

type ModuleStatus = AdminUpdateModuleRequest['status'];
const STATUS_COLOR: Record<ModuleStatus, string> = { active: 'green', deprecated: 'orange', disabled: 'red' };
const CONSEQUENCE: Record<ModuleStatus, string> = {
  active: 'The module is offered in organization catalogs and can be installed again.',
  deprecated:
    'The module leaves organization catalogs and cannot be newly installed. Existing installations keep running.',
  disabled:
    'The module leaves organization catalogs and cannot be newly installed. Existing installations keep running.',
};

/** `/admin/modules` — module registry with the platform-wide status switch (platform admin). */
export function AdminModulesPage() {
  const { message, modal } = App.useApp();
  const { canManage } = usePlatformAccess();
  const modules = useAdminModules();
  const setStatus = useSetModuleStatus();
  useRedirectWhenUnauthenticated(modules.error);

  const change = (m: AdminModuleSummary, status: ModuleStatus) => {
    if (status === m.status) return;
    modal.confirm({
      title: `Set “${m.name}” to ${status}?`,
      content: CONSEQUENCE[status],
      okText: `Set ${status}`,
      okButtonProps: { danger: status !== 'active' },
      onOk: () =>
        setStatus.mutateAsync({ moduleKey: m.key, status }).then(
          () => void message.success(`“${m.name}” is now ${status}.`),
          (error: unknown) => void message.error(errorMessage(error)),
        ),
    });
  };

  const columns: TableProps<AdminModuleSummary>['columns'] = [
    {
      key: 'name',
      title: 'Module',
      render: (_v, m) => (
        <div className="flex flex-col">
          <span className="font-medium">{m.name}</span>
          <code className="text-xs text-[var(--color-text-muted)]">{m.key}</code>
        </div>
      ),
    },
    { key: 'version', title: 'Latest version', render: (_v, m) => m.latestVersion ?? '—' },
    { key: 'installs', title: 'Installations', dataIndex: 'installationCount' },
    {
      key: 'enabled',
      title: 'Platform enabled',
      render: (_v, m) => <Tag color={m.platformEnabled ? 'green' : 'default'}>{m.platformEnabled ? 'yes' : 'no'}</Tag>,
    },
    {
      key: 'status',
      title: 'Status',
      render: (_v, m) =>
        canManage ? (
          <Radio.Group
            size="small"
            optionType="button"
            buttonStyle="solid"
            aria-label={`Status of ${m.name}`}
            value={m.status}
            disabled={setStatus.isPending}
            onChange={(e) => change(m, e.target.value as ModuleStatus)}
            options={ADMIN_MODULE_STATUSES.map((value) => ({ value, label: value }))}
          />
        ) : (
          <Tag color={STATUS_COLOR[m.status]}>{m.status}</Tag>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Modules"
        description="Module registry. Non-active modules cannot be installed by organizations."
      />
      <Card>
        {modules.isError ? <QueryError error={modules.error} retry={() => void modules.refetch()} /> : null}
        {modules.isPending ? (
          <LoadingSkeleton />
        ) : (
          <Table<AdminModuleSummary>
            rowKey="key"
            size="small"
            aria-label="Modules"
            columns={columns}
            dataSource={modules.data ?? []}
            pagination={false}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: 'No modules are registered.' }}
          />
        )}
      </Card>
    </div>
  );
}
