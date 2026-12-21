'use client';

import type { SettingsMap } from '@nexuscore/contracts';
import { Alert, App, Button, Card, Form, Input, InputNumber, Switch, Typography } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';

import { errorMessage } from '@/lib/error-messages';

import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { usePlatformAccess } from './access';
import { AdminPageHeader } from './admin-ui';
import { useAdminSettings, useUpdateAdminSettings } from './api';

const LABELS: Record<string, string> = {
  'platform.signup_enabled': 'Allow new user registration',
};

function SettingField({ settingKey, value, disabled }: { settingKey: string; value: unknown; disabled: boolean }) {
  const label = LABELS[settingKey] ?? settingKey;
  if (typeof value === 'boolean')
    return (
      <Form.Item name={settingKey} label={label} valuePropName="checked">
        <Switch disabled={disabled} />
      </Form.Item>
    );
  if (typeof value === 'number')
    return (
      <Form.Item name={settingKey} label={label}>
        <InputNumber disabled={disabled} />
      </Form.Item>
    );
  if (typeof value === 'string')
    return (
      <Form.Item name={settingKey} label={label}>
        <Input disabled={disabled} />
      </Form.Item>
    );
  return (
    <Form.Item label={label}>
      <Typography.Text code>{JSON.stringify(value)}</Typography.Text>
    </Form.Item>
  );
}

function SettingsForm({ settings }: { settings: SettingsMap }) {
  const { message } = App.useApp();
  const { canManage } = usePlatformAccess();
  const update = useUpdateAdminSettings();
  const [form] = Form.useForm<SettingsMap>();
  const keys = Object.keys(settings).sort();

  const onFinish = (values: SettingsMap) => {
    const patch: SettingsMap = {};
    for (const key of keys) if (values[key] !== undefined && values[key] !== settings[key]) patch[key] = values[key];
    if (Object.keys(patch).length === 0) return;
    update.mutate(patch, { onSuccess: () => void message.success('Platform settings saved.') });
  };

  if (keys.length === 0) return <Typography.Text type="secondary">No platform settings are available.</Typography.Text>;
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
      ) : null}
    </Form>
  );
}

/** `/admin/settings` — platform settings registry (support reads, platform admin edits). */
export function AdminSettingsPage() {
  const settings = useAdminSettings();
  useRedirectWhenUnauthenticated(settings.error);
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <AdminPageHeader title="Platform settings" description="Platform-wide configuration." />
      <Card>
        {settings.isPending ? (
          <LoadingSkeleton />
        ) : settings.isError ? (
          <QueryError error={settings.error} retry={() => void settings.refetch()} />
        ) : (
          <SettingsForm key={JSON.stringify(settings.data)} settings={settings.data} />
        )}
      </Card>
    </div>
  );
}
