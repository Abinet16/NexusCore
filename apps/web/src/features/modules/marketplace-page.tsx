'use client';

import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import {
  Alert,
  App,
  Button,
  Descriptions,
  Drawer,
  Empty,
  Space,
  Table,
  type TableProps,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import Link from 'next/link';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { usePermission } from '../authorization/use-permission';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { workspacePath } from '../session/post-login';
import { useWorkspace } from '../workspace/workspace-context';
import { type CatalogModule, useInstallModule, useModuleCatalog } from './api';
import { blockedReasonText, STATUS_COLOR, STATUS_LABEL } from './format';

function AvailabilityTag({ module }: { module: CatalogModule }) {
  const status = module.installation?.status as keyof typeof STATUS_LABEL | undefined;
  if (status && status !== 'uninstalled' && status !== 'failed')
    return <Tag color={STATUS_COLOR[status]}>{STATUS_LABEL[status]}</Tag>;
  if (status === 'failed') return <Tag color="error">{STATUS_LABEL.failed}</Tag>;
  if (module.entitlementStatus === 'missing') return <Tag color="warning">Plan upgrade required</Tag>;
  if (module.entitlementStatus === 'unknown') return <Tag>Plan check unavailable</Tag>;
  if (!module.installable) return <Tag>Unavailable</Tag>;
  return <Tag color="blue">Available</Tag>;
}

function ModuleDetails({
  module,
  canInstall,
  installing,
  onInstall,
  onClose,
  billingHref,
}: {
  module: CatalogModule | null;
  canInstall: boolean;
  installing: boolean;
  onInstall: (m: CatalogModule) => void;
  onClose: () => void;
  billingHref: string;
}) {
  const blockers = module?.blockedReasons.filter((r) => r.code !== 'ALREADY_INSTALLED') ?? [];
  return (
    <Drawer
      open={Boolean(module)}
      onClose={onClose}
      size={480}
      title={module?.name ?? 'Module'}
      destroyOnHidden
      footer={
        module && canInstall && !module.installation ? (
          <Button type="primary" disabled={!module.installable} loading={installing} onClick={() => onInstall(module)}>
            Install {module.name}
          </Button>
        ) : null
      }
    >
      {module ? (
        <div className="flex flex-col gap-4">
          <Typography.Paragraph>{module.description}</Typography.Paragraph>
          <Descriptions column={1} size="small" bordered>
            <Descriptions.Item label="Module key">
              <code>{module.key}</code>
            </Descriptions.Item>
            <Descriptions.Item label="Version">{module.version}</Descriptions.Item>
            {module.author ? <Descriptions.Item label="Author">{module.author}</Descriptions.Item> : null}
            {module.category ? <Descriptions.Item label="Category">{module.category}</Descriptions.Item> : null}
            <Descriptions.Item label="Status">
              <AvailabilityTag module={module} />
            </Descriptions.Item>
            <Descriptions.Item label="Required features">
              {module.features.length === 0 ? (
                '—'
              ) : (
                <ul className="m-0 list-none p-0">
                  {module.features.map((f) => (
                    <li key={f.key}>
                      <code>{f.key}</code>{' '}
                      <span className="text-[var(--color-text-muted)]">
                        {f.enabled === null ? '(unknown)' : f.enabled ? '(included)' : '(not in your plan)'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Descriptions.Item>
          </Descriptions>
          {blockers.length > 0 ? (
            <Alert
              type="warning"
              showIcon
              title="This module cannot be installed yet"
              description={
                <div className="flex flex-col gap-1">
                  <ul className="m-0 ps-4">
                    {blockers.map((r, i) => (
                      <li key={i}>{blockedReasonText(r)}</li>
                    ))}
                  </ul>
                  {module.entitlementStatus === 'missing' ? (
                    <Link href={billingHref}>View plans and upgrade</Link>
                  ) : null}
                </div>
              }
            />
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}

/** `/o/[orgSlug]/modules` — the module marketplace: browse published modules, details, install. */
export function MarketplacePage() {
  const { message } = App.useApp();
  const { organization } = useWorkspace();
  const canInstall = usePermission(CORE_PERMISSIONS.MODULES_INSTALL);
  const catalog = useModuleCatalog(organization.id);
  const install = useInstallModule(organization.id);
  useRedirectWhenUnauthenticated(catalog.error);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [installingKey, setInstallingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const base = workspacePath(organization.slug);
  const selected = catalog.data?.find((m) => m.key === selectedKey) ?? null;

  const doInstall = (m: CatalogModule) => {
    setActionError(null);
    setInstallingKey(m.key);
    install.mutate(
      { key: m.key, version: m.version },
      {
        onSuccess: () => void message.success(`Installing “${m.name}”…`),
        onError: (error) =>
          setActionError(
            errorMessage(error, {
              ENTITLEMENT_REQUIRED: `Your plan does not include “${m.name}”. Upgrade your plan to install it.`,
              LIMIT_EXCEEDED: 'Your plan limit for installed modules has been reached.',
              CONFLICT: `“${m.name}” is already installed.`,
            }),
          ),
        onSettled: () => setInstallingKey(null),
      },
    );
  };

  const columns: TableProps<CatalogModule>['columns'] = [
    {
      key: 'name',
      title: 'Module',
      render: (_v, m) => (
        <div className="flex flex-col">
          <span className="font-medium">{m.name}</span>
          <span className="text-xs text-[var(--color-text-muted)]">{m.description}</span>
        </div>
      ),
    },
    {
      key: 'category',
      title: 'Category',
      dataIndex: 'category',
      responsive: ['md'],
      render: (v: string | null) => v ?? '—',
    },
    { key: 'version', title: 'Version', dataIndex: 'version', responsive: ['md'] },
    { key: 'status', title: 'Status', render: (_v, m) => <AvailabilityTag module={m} /> },
    {
      key: 'actions',
      title: <span className="sr-only">Actions</span>,
      align: 'right',
      render: (_v, m) => (
        <Space size="small" wrap className="justify-end">
          <Button size="small" onClick={() => setSelectedKey(m.key)} aria-label={`Details of ${m.name}`}>
            Details
          </Button>
          {canInstall && !m.installation ? (
            <Tooltip title={m.installable ? undefined : m.blockedReasons.map(blockedReasonText).join(' ')}>
              <span>
                <Button
                  size="small"
                  type="primary"
                  disabled={!m.installable}
                  loading={installingKey === m.key}
                  onClick={() => doInstall(m)}
                  aria-label={`Install ${m.name}`}
                >
                  Install
                </Button>
              </span>
            </Tooltip>
          ) : null}
        </Space>
      ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Typography.Title level={1} className="!mb-1 !text-2xl">
            Module marketplace
          </Typography.Title>
          <Typography.Text type="secondary">Add capabilities to your organization.</Typography.Text>
        </div>
        <Link href={`${base}/modules/installed`}>Installed modules</Link>
      </div>
      {!canInstall ? (
        <Alert
          type="info"
          showIcon
          title="You can browse modules, but installing requires the modules.install permission."
        />
      ) : null}
      {actionError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          closable={{ onClose: () => setActionError(null) }}
          title={actionError}
        />
      ) : null}
      {catalog.isError ? (
        <Alert
          type="error"
          showIcon
          role="alert"
          title={errorMessage(catalog.error)}
          action={
            <Button size="small" onClick={() => void catalog.refetch()}>
              Retry
            </Button>
          }
        />
      ) : (
        <Table<CatalogModule>
          scroll={{ x: 'max-content' }}
          rowKey="key"
          columns={columns}
          dataSource={catalog.data ?? []}
          loading={catalog.isPending}
          pagination={false}
          locale={{ emptyText: <Empty description="No modules are available yet." /> }}
          aria-label="Available modules"
        />
      )}
      <ModuleDetails
        module={selected}
        canInstall={canInstall}
        installing={installingKey === selected?.key}
        onInstall={doInstall}
        onClose={() => setSelectedKey(null)}
        billingHref={`${base}/billing`}
      />
    </div>
  );
}
