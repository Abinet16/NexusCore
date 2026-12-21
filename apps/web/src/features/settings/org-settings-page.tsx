'use client';

import { CORE_PERMISSIONS, type SettingsMap } from '@nexuscore/contracts';
import { Alert, App, Button, Card, Form, Select, Switch, Typography } from 'antd';
import { LoadingSkeleton } from '@/components/query-state';

import { errorMessage } from '@/lib/error-messages';

import { usePermission } from '../authorization/use-permission';
import { useWorkspaceIds } from '../workspace/workspace-context';
import { useOrgSettings, useUpdateOrgSettings } from './api';
import { localeOptions, timezoneOptions } from './options';

const LABELS: Record<string, string> = {
  'general.locale': 'Default language',
  'general.timezone': 'Time zone',
  'security.require_2fa': 'Require two-factor authentication',
};

function SettingField({ settingKey, value, disabled }: { settingKey: string; value: unknown; disabled: boolean }) {
  const label = LABELS[settingKey] ?? settingKey;
  switch (settingKey) {
    case 'general.locale':
      return (
        <Form.Item name={settingKey} label={label}>
          <Select disabled={disabled} options={localeOptions(value)} showSearch optionFilterProp="label" />
        </Form.Item>
      );
    case 'general.timezone':
      return (
        <Form.Item name={settingKey} label={label}>
          <Select disabled={disabled} options={timezoneOptions(value)} showSearch optionFilterProp="label" />
        </Form.Item>
      );
    case 'security.require_2fa':
      return (
        <Form.Item
          name={settingKey}
          label={label}
          valuePropName="checked"
          extra="Enforcement coming soon. The setting is stored but not applied yet."
        >
          <Switch disabled={disabled} />
        </Form.Item>
      );
    default:
      return (
        <Form.Item label={label}>
          <Typography.Text code>{JSON.stringify(value)}</Typography.Text>
        </Form.Item>
      );
  }
}

function SettingsForm({ settings, canManage, orgId }: { settings: SettingsMap; canManage: boolean; orgId: string }) {
  const { message } = App.useApp();
  const update = useUpdateOrgSettings(orgId);
  const [form] = Form.useForm<SettingsMap>();
  const keys = Object.keys(settings).sort();

  const onFinish = (values: SettingsMap) => {
    const patch: SettingsMap = {};
    for (const key of keys) if (values[key] !== undefined && values[key] !== settings[key]) patch[key] = values[key];
    if (Object.keys(patch).length === 0) return;
    update.mutate(patch, {
      onSuccess: () => void message.success('Settings saved.'),
    });
  };

  return (
    <Form form={form} layout="vertical" initialValues={settings} onFinish={onFinish} disabled={!canManage}>
      {keys.map((key) => (
        <SettingField key={key} settingKey={key} value={settings[key]} disabled={!canManage} />
      ))}
      {update.isError ? (
        <Alert className="!mb-4" type="error" showIcon role="alert" title={errorMessage(update.error)} />
      ) : null}
      {canManage ? (
        <Button type="primary" htmlType="submit" loading={update.isPending}>
          Save settings
        </Button>
      ) : (
        <Alert type="info" showIcon title="You can view these settings but not change them." />
      )}
    </Form>
  );
}

/** Organization settings (settings.read; editing needs settings.manage). */
export function OrganizationSettingsPage() {
  const { orgId } = useWorkspaceIds();
  const canManage = usePermission(CORE_PERMISSIONS.SETTINGS_MANAGE);
  const settings = useOrgSettings(orgId);

  return (
    <div className="flex max-w-2xl flex-col gap-4">
      <Typography.Title level={1} className="!mb-0 !text-2xl">
        Organization settings
      </Typography.Title>
      <Card>
        {settings.isPending ? (
          <LoadingSkeleton />
        ) : settings.isError ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            title={errorMessage(settings.error)}
            action={
              <Button size="small" onClick={() => void settings.refetch()}>
                Retry
              </Button>
            }
          />
        ) : (
          <SettingsForm
            key={JSON.stringify(settings.data)}
            settings={settings.data}
            canManage={canManage}
            orgId={orgId}
          />
        )}
      </Card>
    </div>
  );
}
