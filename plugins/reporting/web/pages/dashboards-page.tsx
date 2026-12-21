import {
  Alert,
  App,
  Button,
  Card,
  Empty,
  Flex,
  Input,
  Popconfirm,
  Progress,
  Segmented,
  Select,
  Skeleton,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';

import type { ModulePageProps } from '@nexuscore/plugin-sdk/web';

import { BASIC_MAX_DAYS, REPORT_KINDS, type ReportKind } from '../../shared/constants';
import type { SavedReportView } from '../../shared/types';
import {
  downloadCsv,
  isUpgradeError,
  raErrorMessage,
  useCreateReport,
  useDeleteReport,
  useOverview,
  useSavedReports,
} from '../api';
import { BarChart } from '../components/charts';
import { permissionChecker } from '../hooks';

const RANGES = [7, 14, 30, 90, 180, 365];
const KIND_LABEL: Record<ReportKind, string> = { activity: 'Activity', members: 'Members', usage: 'Plan usage' };

/** `/dashboards` — overview (members, activity, plan usage), CSV export and saved reports. */
export function DashboardsPage({ organizationId, permissions }: ModulePageProps) {
  const can = permissionChecker(permissions);
  const { message } = App.useApp();
  const [days, setDays] = useState<number | undefined>(undefined);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ReportKind>('activity');
  const [busy, setBusy] = useState<string | null>(null);

  const overview = useOverview(organizationId, days);
  const reports = useSavedReports(organizationId);
  const create = useCreateReport(organizationId);
  const remove = useDeleteReport(organizationId);

  const o = overview.data;
  const advanced = o?.advanced === true;
  const currentDays = o?.range.days ?? days ?? BASIC_MAX_DAYS;

  const run = async (id: string, job: () => Promise<unknown>, success?: string) => {
    setBusy(id);
    try {
      await job();
      if (success) void message.success(success);
    } catch (error) {
      void message.error(raErrorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  const upgradeHint = (
    <Alert
      type="info"
      showIcon
      title="Advanced reporting is not part of your plan"
      description="Ranges over 30 days, saved reports over 30 days and CSV export need the Advanced reporting feature. Upgrade your plan to unlock them."
    />
  );
  const failed = overview.isError ? overview.error : null;

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap gap={12}>
        <Segmented<number>
          aria-label="Date range"
          value={currentDays}
          onChange={setDays}
          options={RANGES.map((d) => ({
            value: d,
            label: `${d}d`,
            disabled: d > BASIC_MAX_DAYS && o !== undefined && !advanced,
          }))}
        />
        {can.canExport ? (
          <Space wrap>
            {REPORT_KINDS.map((k) => (
              <Button
                key={k}
                size="small"
                disabled={o !== undefined && !advanced}
                loading={busy === `export-${k}`}
                onClick={() =>
                  void run(`export-${k}`, () => downloadCsv(organizationId, { kind: k, days: currentDays }))
                }
              >
                Export {KIND_LABEL[k].toLowerCase()} CSV
              </Button>
            ))}
          </Space>
        ) : null}
      </Flex>

      {o && !advanced ? upgradeHint : null}

      {failed ? (
        <Alert
          type={isUpgradeError(failed) ? 'info' : 'error'}
          showIcon
          role="alert"
          title={raErrorMessage(failed)}
          action={
            isUpgradeError(failed) ? (
              <Button size="small" onClick={() => setDays(BASIC_MAX_DAYS)}>
                Use 30 days
              </Button>
            ) : (
              <Button size="small" onClick={() => void overview.refetch()}>
                Retry
              </Button>
            )
          }
        />
      ) : null}

      {overview.isLoading ? <Skeleton active aria-busy /> : null}

      {o ? (
        <>
          <Space size={32} wrap>
            <Statistic title="Members" value={o.members.total} />
            <Statistic title="Active" value={o.members.active} />
            <Statistic title="Suspended" value={o.members.suspended} />
            <Statistic title={`Activity (${o.range.days} days)`} value={o.activity.total} />
          </Space>

          <Flex gap={16} wrap>
            <Card title="Members joined per day" style={{ flex: '1 1 320px' }}>
              <BarChart
                label="Members joined per day"
                points={o.members.growth.map((p) => ({ label: p.date, value: p.joined }))}
              />
            </Card>
            <Card title="Activity per day" style={{ flex: '1 1 320px' }}>
              <BarChart
                label="Activity per day"
                points={o.activity.byDay.map((p) => ({ label: p.date, value: p.count }))}
              />
            </Card>
          </Flex>

          <Flex gap={16} wrap align="stretch">
            <Card title="Top activity" style={{ flex: '1 1 320px' }}>
              <Table<{ action: string; count: number }>
                aria-label="Top activity"
                size="small"
                rowKey="action"
                pagination={false}
                dataSource={o.activity.byAction.slice(0, 10)}
                locale={{ emptyText: <Empty description="No activity in this range" /> }}
                columns={[
                  { title: 'Action', dataIndex: 'action' },
                  { title: 'Events', dataIndex: 'count', align: 'right' },
                ]}
              />
            </Card>
            <Card title="Plan usage" style={{ flex: '1 1 320px' }}>
              {o.usage.length === 0 ? (
                <Empty description="No usage figures for your plan" />
              ) : (
                <ul aria-label="Plan usage" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                  {o.usage.map((u) => (
                    <li key={u.key} style={{ marginBottom: 12 }}>
                      <Flex justify="space-between">
                        <span>{u.name}</span>
                        <Typography.Text type="secondary">
                          {u.used ?? '–'} / {u.limit ?? 'Unlimited'}
                        </Typography.Text>
                      </Flex>
                      {u.percent !== null ? (
                        <Progress
                          percent={Math.min(100, u.percent)}
                          size="small"
                          status={u.percent >= 100 ? 'exception' : 'normal'}
                          aria-label={`${u.name} usage`}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </Flex>
        </>
      ) : null}

      <Card title="Saved reports">
        {can.canManageReports ? (
          <Flex gap={8} wrap style={{ marginBottom: 16 }}>
            <Input
              aria-label="Report name"
              placeholder="Report name"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              style={{ width: 240 }}
            />
            <Select<ReportKind>
              aria-label="Report kind"
              value={kind}
              onChange={setKind}
              options={REPORT_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
              style={{ width: 160 }}
            />
            <Button
              type="primary"
              disabled={!name.trim()}
              loading={create.isPending}
              onClick={() =>
                void run(
                  'create',
                  async () => {
                    await create.mutateAsync({ name: name.trim(), kind, rangeDays: currentDays });
                    setName('');
                  },
                  'Report saved',
                )
              }
            >
              Save report ({currentDays}d)
            </Button>
          </Flex>
        ) : null}
        {reports.isError ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            title={raErrorMessage(reports.error)}
            action={
              <Button size="small" onClick={() => void reports.refetch()}>
                Retry
              </Button>
            }
          />
        ) : null}
        <Table<SavedReportView>
          aria-label="Saved reports"
          rowKey="id"
          size="small"
          loading={reports.isLoading}
          pagination={false}
          dataSource={reports.data ?? []}
          locale={{ emptyText: reports.isLoading ? ' ' : <Empty description="No saved reports yet" /> }}
          columns={[
            { title: 'Name', dataIndex: 'name' },
            { title: 'Kind', dataIndex: 'kind', render: (k: ReportKind) => <Tag>{KIND_LABEL[k]}</Tag> },
            { title: 'Range', dataIndex: 'rangeDays', render: (d: number) => `${d} days` },
            {
              title: 'Actions',
              key: 'actions',
              render: (_: unknown, r) => (
                <Space>
                  {can.canExport ? (
                    <Button
                      size="small"
                      loading={busy === `export-${r.id}`}
                      onClick={() => void run(`export-${r.id}`, () => downloadCsv(organizationId, { reportId: r.id }))}
                    >
                      Export CSV
                    </Button>
                  ) : null}
                  {can.canManageReports ? (
                    <Popconfirm
                      title="Delete this saved report?"
                      okText="Delete"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => run(`delete-${r.id}`, () => remove.mutateAsync(r.id), 'Report deleted')}
                    >
                      <Button size="small" danger>
                        Delete
                      </Button>
                    </Popconfirm>
                  ) : null}
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </Flex>
  );
}

export default DashboardsPage;
