'use client';

import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import { Alert, App, Button, Drawer, Empty, Space, Table, type TableProps, Tag, Typography } from 'antd';
import { LoadingSkeleton } from '@/components/query-state';
import Link from 'next/link';
import { useState } from 'react';

import { ApiError } from '@/lib/api-client';
import { errorMessage } from '@/lib/error-messages';

import { usePermission } from '../authorization/use-permission';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { workspacePath } from '../session/post-login';
import { useWorkspace } from '../workspace/workspace-context';
import {
  type ModuleInstallation,
  useActivateModule,
  useDeactivateModule,
  useInstalledModules,
  useInstallModule,
  useModuleConfiguration,
  useUninstallModule,
} from './api';
import { ModuleConfigForm } from './config-form';
import { STATUS_COLOR, STATUS_LABEL } from './format';

/** Lifecycle error wording; dependency conflicts name the modules involved. */
function lifecycleError(error: unknown, name: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'CONFLICT' && error.meta.rule === 'active_dependents')
      return `Other active modules depend on “${name}”: ${String(error.meta.modules)}. Deactivate or uninstall them first.`;
    if (error.code === 'BUSINESS_RULE_VIOLATION' && error.meta.rule === 'dependency_not_active')
      return `“${name}” requires other modules to be installed and active first: ${String(error.meta.modules)}.`;
    if (error.code === 'BUSINESS_RULE_VIOLATION' && error.meta.rule === 'module_hook_failed')
      return `“${name}” could not complete the operation (its lifecycle hook failed). Try again or contact support.`;
    if (error.code === 'ENTITLEMENT_REQUIRED')
      return `Your plan no longer includes “${name}”. Upgrade your plan to enable it.`;
  }
  return errorMessage(error);
}

function ConfigureDrawer({
  item,
  canManage,
  onClose,
}: {
  item: ModuleInstallation | null;
  canManage: boolean;
  onClose: () => void;
}) {
  const { organization } = useWorkspace();
  const config = useModuleConfiguration(organization.id, item?.moduleKey ?? '', Boolean(item));
  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
      size={520}
      title={item ? `Configure ${item.name}` : 'Configure module'}
      destroyOnHidden
    >
      {config.isPending ? (
        <LoadingSkeleton />
      ) : config.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={errorMessage(config.error)}
          action={
            <Button size="small" onClick={() => void config.refetch()}>
              Retry
            </Button>
          }
        />
      ) : item ? (
        <ModuleConfigForm
          orgId={organization.id}
          moduleKey={item.moduleKey}
          schema={config.data.schema}
          values={config.data.values}
          canManage={canManage}
          onSaved={onClose}
        />
      ) : null}
    </Drawer>
  );
}

/** `/o/[orgSlug]/modules/installed` — installed modules: enable / disable, configure, uninstall. */
export function InstalledModulesPage() {
  const { message, modal } = App.useApp();
  const { organization } = useWorkspace();
  const canManage = usePermission(CORE_PERMISSIONS.MODULES_MANAGE);
  const canInstall = usePermission(CORE_PERMISSIONS.MODULES_INSTALL);
  const installed = useInstalledModules(organization.id);
  const activate = useActivateModule(organization.id);
  const deactivate = useDeactivateModule(organization.id);
  const uninstall = useUninstallModule(organization.id);
  const reinstall = useInstallModule(organization.id);
  useRedirectWhenUnauthenticated(installed.error);

  const [configuring, setConfiguring] = useState<ModuleInstallation | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const base = workspacePath(organization.slug);

  const run = (
    item: ModuleInstallation,
    mutate: (key: string, opts: { onSuccess: () => void; onError: (e: unknown) => void }) => void,
    success: string,
  ) => {
    setActionError(null);
    mutate(item.moduleKey, {
      onSuccess: () => void message.success(success),
      onError: (error) => setActionError(lifecycleError(error, item.name)),
    });
  };

  const confirmDeactivate = (item: ModuleInstallation) =>
    modal.confirm({
      title: `Disable “${item.name}”?`,
      content: 'Its navigation and routes become unavailable until you enable it again. Its data is kept.',
      okText: 'Disable module',
      onOk: () => run(item, (k, o) => deactivate.mutate(k, o), `“${item.name}” disabled.`),
    });

  const confirmUninstall = (item: ModuleInstallation) =>
    modal.confirm({
      title: `Uninstall “${item.name}”?`,
      content:
        item.status === 'failed'
          ? 'The failed installation is removed.'
          : 'The module is removed from this organization. Its data is retained for the period defined by the module, then deleted.',
      okText: 'Uninstall module',
      okButtonProps: { danger: true },
      onOk: () => run(item, (k, o) => uninstall.mutate(k, o), `“${item.name}” is being uninstalled.`),
    });

  const columns: TableProps<ModuleInstallation>['columns'] = [
    {
      key: 'name',
      title: 'Module',
      render: (_v, m) => (
        <div className="flex flex-col">
          <span className="font-medium">{m.name}</span>
          <code className="text-xs text-[var(--color-text-muted)]">{m.moduleKey}</code>
          {m.status === 'failed' && m.failureReason ? (
            <span className="text-xs text-[var(--color-error)]">{m.failureReason}</span>
          ) : null}
        </div>
      ),
    },
    { key: 'version', title: 'Version', dataIndex: 'version', responsive: ['md'] },
    {
      key: 'status',
      title: 'Status',
      render: (_v, m) => <Tag color={STATUS_COLOR[m.status]}>{STATUS_LABEL[m.status]}</Tag>,
    },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, m) => {
        const settled = m.status === 'active' || m.status === 'inactive';
        return (
          <Space size="small" wrap className="justify-end">
            {m.status === 'active' ? (
              <Link href={`${base}/m/${encodeURIComponent(m.moduleKey)}`} aria-label={`Open ${m.name}`}>
                Open
              </Link>
            ) : null}
            {settled ? (
              <Button size="small" onClick={() => setConfiguring(m)} aria-label={`Configure ${m.name}`}>
                Configure
              </Button>
            ) : null}
            {canManage && m.status === 'active' ? (
              <Button
                size="small"
                loading={deactivate.isPending && deactivate.variables === m.moduleKey}
                onClick={() => confirmDeactivate(m)}
                aria-label={`Disable ${m.name}`}
              >
                Disable
              </Button>
            ) : null}
            {canManage && m.status === 'inactive' ? (
              <Button
                size="small"
                loading={activate.isPending && activate.variables === m.moduleKey}
                onClick={() => run(m, (k, o) => activate.mutate(k, o), `“${m.name}” enabled.`)}
                aria-label={`Enable ${m.name}`}
              >
                Enable
              </Button>
            ) : null}
            {canInstall && m.status === 'failed' ? (
              <Button
                size="small"
                onClick={() => {
                  setActionError(null);
                  reinstall.mutate({ key: m.moduleKey }, { onError: (e) => setActionError(lifecycleError(e, m.name)) });
                }}
                aria-label={`Retry installing ${m.name}`}
              >
                Retry
              </Button>
            ) : null}
            {canInstall && (settled || m.status === 'failed') ? (
              <Button size="small" danger onClick={() => confirmUninstall(m)} aria-label={`Uninstall ${m.name}`}>
                Uninstall
              </Button>
            ) : null}
          </Space>
        );
      },
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Typography.Title level={1} className="!mb-1 !text-2xl">
            Installed modules
          </Typography.Title>
          <Typography.Text type="secondary">Enable, configure or remove modules of this organization.</Typography.Text>
        </div>
        <Link href={`${base}/modules`}>Browse marketplace</Link>
      </div>
      {actionError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          closable={{ onClose: () => setActionError(null) }}
          title={actionError}
        />
      ) : null}
      {installed.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={errorMessage(installed.error)}
          action={
            <Button size="small" onClick={() => void installed.refetch()}>
              Retry
            </Button>
          }
        />
      ) : (
        <Table<ModuleInstallation>
          scroll={{ x: 'max-content' }}
          rowKey="moduleKey"
          columns={columns}
          dataSource={installed.data ?? []}
          loading={installed.isPending}
          pagination={false}
          locale={{
            emptyText: (
              <Empty description="No modules installed yet.">
                <Link href={`${base}/modules`}>Browse the marketplace</Link>
              </Empty>
            ),
          }}
          aria-label="Installed modules"
        />
      )}
      <ConfigureDrawer item={configuring} canManage={canManage} onClose={() => setConfiguring(null)} />
    </div>
  );
}
