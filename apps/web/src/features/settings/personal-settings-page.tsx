'use client';

import type { NotificationPreferenceView } from '@nexuscore/contracts';
import { Alert, App, Button, Card, Form, Popconfirm, Select, Switch, Table, Typography } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useMemo } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { authApi } from '../auth/auth-api';
import { TwoFactorSetup } from '../auth/two-factor-setup';
import { formatDateTime } from '../authorization/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import {
  useMySettings,
  useNotificationPreferences,
  useUpdateMySettings,
  useUpdateNotificationPreferences,
} from './api';
import { localeOptions, THEMES } from './options';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/lib/query-keys';

function PreferencesForm() {
  const settings = useMySettings();
  const update = useUpdateMySettings();
  const { message } = App.useApp();
  if (settings.isPending) return <LoadingSkeleton />;
  if (settings.isError) return <QueryError error={settings.error} retry={() => void settings.refetch()} />;
  const data = settings.data;
  return (
    <Form
      layout="vertical"
      initialValues={{ locale: data['locale'], 'ui.theme': data['ui.theme'] }}
      onFinish={(values: Record<string, unknown>) =>
        update.mutate(values, { onSuccess: () => void message.success('Preferences saved.') })
      }
    >
      <Form.Item name="locale" label="Language">
        <Select options={localeOptions(data['locale'])} showSearch optionFilterProp="label" />
      </Form.Item>
      <Form.Item name="ui.theme" label="Theme">
        <Select options={THEMES.map((t) => ({ ...t }))} />
      </Form.Item>
      {update.isError ? (
        <Alert className="!mb-4" type="error" showIcon role="alert" title={errorMessage(update.error)} />
      ) : null}
      <Button type="primary" htmlType="submit" loading={update.isPending}>
        Save preferences
      </Button>
    </Form>
  );
}

interface MatrixRow {
  type: string;
  label: string;
  in_app?: boolean;
  email?: boolean;
}

function NotificationMatrix() {
  const prefs = useNotificationPreferences();
  const update = useUpdateNotificationPreferences();
  const rows = useMemo<MatrixRow[]>(() => {
    const byType = new Map<string, MatrixRow>();
    for (const p of prefs.data ?? []) {
      const row = byType.get(p.type) ?? { type: p.type, label: p.label };
      row[p.channel] = p.enabled;
      byType.set(p.type, row);
    }
    return [...byType.values()];
  }, [prefs.data]);

  if (prefs.isPending) return <LoadingSkeleton />;
  if (prefs.isError) return <QueryError error={prefs.error} retry={() => void prefs.refetch()} />;

  const toggle = (row: MatrixRow, channel: NotificationPreferenceView['channel']) => (
    <Switch
      aria-label={`${row.label} ${channel === 'in_app' ? 'in-app' : 'email'}`}
      checked={row[channel] ?? false}
      disabled={update.isPending}
      onChange={(enabled) => update.mutate({ preferences: [{ type: row.type, channel, enabled }] })}
    />
  );
  const cell = (channel: NotificationPreferenceView['channel']) => (_: unknown, row: MatrixRow) =>
    row[channel] === undefined ? '—' : toggle(row, channel);

  return (
    <>
      {update.isError ? (
        <Alert className="!mb-4" type="error" showIcon role="alert" title={errorMessage(update.error)} />
      ) : null}
      <Table<MatrixRow>
        aria-label="Notification preferences"
        scroll={{ x: 'max-content' }}
        rowKey="type"
        size="small"
        pagination={false}
        dataSource={rows}
        columns={[
          { title: 'Notification', dataIndex: 'label' },
          { title: 'In-app', key: 'in_app', align: 'center', render: cell('in_app') },
          { title: 'Email', key: 'email', align: 'center', render: cell('email') },
        ]}
      />
    </>
  );
}

function Sessions() {
  const queryClient = useQueryClient();
  const sessions = useQuery({ queryKey: queryKeys.me.sessions(), queryFn: () => authApi.listSessions() });
  const revoke = useMutation({
    mutationFn: (token: string) => authApi.revokeSession(token),
    onSettled: () => queryClient.invalidateQueries({ queryKey: queryKeys.me.sessions() }),
  });
  if (sessions.isError) return <QueryError error={sessions.error} retry={() => void sessions.refetch()} />;
  return (
    <>
      {revoke.isError ? (
        <Alert className="!mb-4" type="error" showIcon role="alert" title={errorMessage(revoke.error)} />
      ) : null}
      <Table
        aria-label="Active sessions"
        scroll={{ x: 'max-content' }}
        rowKey="id"
        size="small"
        pagination={false}
        loading={sessions.isPending}
        dataSource={sessions.data ?? []}
        columns={[
          { title: 'Device', dataIndex: 'userAgent', ellipsis: true, render: (v: string | null) => v ?? 'Unknown' },
          { title: 'IP address', dataIndex: 'ipAddress', render: (v: string | null) => v ?? '—' },
          { title: 'Signed in', dataIndex: 'createdAt', render: (v: string | Date) => formatDateTime(String(v)) },
          {
            title: '',
            key: 'actions',
            render: (_, s) => (
              <Popconfirm
                title="Revoke this session?"
                description="If it is your current session you will be signed out."
                okText="Revoke"
                onConfirm={() => revoke.mutate(s.token)}
              >
                <Button size="small" danger>
                  Revoke
                </Button>
              </Popconfirm>
            ),
          },
        ]}
      />
    </>
  );
}

/** Account area `/settings`: locale/theme, notification preference matrix and active sessions. */
export function PersonalSettingsPage() {
  const redirecting = useRedirectWhenUnauthenticated(useMySettings().error);
  if (redirecting) return null;
  return (
    <div className="flex flex-col gap-4">
      <Typography.Title level={1} className="!mb-0 !text-2xl">
        Account settings
      </Typography.Title>
      <Card title="Preferences">
        <PreferencesForm />
      </Card>
      <Card title="Notifications">
        <NotificationMatrix />
      </Card>
      <Card title="Two-factor authentication">
        <TwoFactorSetup />
      </Card>
      <Card title="Active sessions">
        <Sessions />
      </Card>
    </div>
  );
}
