'use client';

import { type AdminPlan, CURRENCY_EXPONENTS, DEFAULT_CURRENCY_EXPONENT } from '@nexuscore/contracts';
import {
  Alert,
  App,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  type TableProps,
  Tag,
} from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';
import { useState } from 'react';

import { errorMessage } from '@/lib/error-messages';

import { formatPrice } from '../billing/format';
import { useRedirectWhenUnauthenticated } from '../session/use-session-actions';
import { usePlatformAccess } from './access';
import { AdminPageHeader } from './admin-ui';
import { useAddPlanPrice, useAdminPlans, useCreatePlan, useUpdatePlan } from './api';

interface PlanForm {
  key: string;
  name: string;
  description?: string;
  isPublic: boolean;
  trialDays: number;
  sortOrder: number;
}

function PlanModal({ plan, open, onClose }: { plan: AdminPlan | null; open: boolean; onClose: () => void }) {
  const { message } = App.useApp();
  const create = useCreatePlan();
  const update = useUpdatePlan();
  const [form] = Form.useForm<PlanForm>();
  const mutation = plan ? update : create;

  const onFinish = (v: PlanForm) => {
    const description = v.description?.trim() ? v.description.trim() : null;
    const done = () => {
      void message.success(plan ? 'Plan updated.' : 'Plan created.');
      onClose();
    };
    if (plan)
      update.mutate(
        {
          planId: plan.id,
          input: {
            name: v.name.trim(),
            description,
            isPublic: v.isPublic,
            trialDays: v.trialDays,
            sortOrder: v.sortOrder,
          },
        },
        { onSuccess: done },
      );
    else
      create.mutate(
        {
          key: v.key.trim(),
          name: v.name.trim(),
          description,
          isPublic: v.isPublic,
          trialDays: v.trialDays,
          sortOrder: v.sortOrder,
        },
        { onSuccess: done },
      );
  };

  return (
    <Modal
      open={open}
      title={plan ? `Edit ${plan.name}` : 'Create plan'}
      okText={plan ? 'Save plan' : 'Create plan'}
      okButtonProps={{ loading: mutation.isPending }}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
    >
      <Form<PlanForm>
        form={form}
        layout="vertical"
        preserve={false}
        onFinish={onFinish}
        initialValues={{
          key: plan?.key ?? '',
          name: plan?.name ?? '',
          description: plan?.description ?? '',
          isPublic: plan?.isPublic ?? true,
          trialDays: plan?.trialDays ?? 0,
          sortOrder: plan?.sortOrder ?? 0,
        }}
      >
        <Form.Item
          name="key"
          label="Key"
          extra="Lower-case letters, digits, “-” and “_”. Cannot be changed later."
          rules={[
            { required: true, message: 'A key is required.' },
            {
              pattern: /^[a-z0-9][a-z0-9_-]*[a-z0-9]$/,
              message: 'Use lower-case letters, digits, “-” or “_” (min 2 characters).',
            },
            { max: 48 },
          ]}
        >
          <Input disabled={plan !== null} />
        </Form.Item>
        <Form.Item
          name="name"
          label="Name"
          rules={[{ required: true, whitespace: true, message: 'A name is required.' }, { max: 100 }]}
        >
          <Input />
        </Form.Item>
        <Form.Item name="description" label="Description" rules={[{ max: 500 }]}>
          <Input.TextArea rows={2} />
        </Form.Item>
        <Space wrap size="large">
          <Form.Item name="trialDays" label="Trial days" rules={[{ type: 'number', min: 0, max: 365 }]}>
            <InputNumber min={0} max={365} precision={0} />
          </Form.Item>
          <Form.Item name="sortOrder" label="Sort order" rules={[{ type: 'number', min: 0, max: 10000 }]}>
            <InputNumber min={0} max={10000} precision={0} />
          </Form.Item>
          <Form.Item name="isPublic" label="Public" valuePropName="checked">
            <Switch />
          </Form.Item>
        </Space>
        {mutation.isError ? <Alert type="error" showIcon role="alert" title={errorMessage(mutation.error)} /> : null}
      </Form>
    </Modal>
  );
}

interface PriceForm {
  currency: string;
  amount: number;
  interval: 'month' | 'year';
  intervalCount: number;
}

function PriceModal({ plan, onClose }: { plan: AdminPlan | null; onClose: () => void }) {
  const { message } = App.useApp();
  const add = useAddPlanPrice();
  const [form] = Form.useForm<PriceForm>();
  return (
    <Modal
      open={plan !== null}
      title={plan ? `Add price to ${plan.name}` : 'Add price'}
      okText="Add price"
      okButtonProps={{ loading: add.isPending }}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
    >
      <Alert
        type="info"
        showIcon
        className="!mb-4"
        title="A new price replaces the active price of the same interval; existing subscriptions keep the price they signed up with."
      />
      <Form<PriceForm>
        form={form}
        layout="vertical"
        preserve={false}
        initialValues={{ currency: 'USD', amount: 0, interval: 'month', intervalCount: 1 }}
        onFinish={(v) => {
          const exponent = CURRENCY_EXPONENTS[v.currency] ?? DEFAULT_CURRENCY_EXPONENT;
          add.mutate(
            {
              planId: plan!.id,
              input: {
                currency: v.currency,
                amountMinor: Math.round(v.amount * 10 ** exponent),
                interval: v.interval,
                intervalCount: v.intervalCount,
              },
            },
            {
              onSuccess: () => {
                void message.success('Price added.');
                onClose();
              },
            },
          );
        }}
      >
        <Form.Item name="currency" label="Currency" rules={[{ required: true }]}>
          <Select options={Object.keys(CURRENCY_EXPONENTS).map((c) => ({ value: c, label: c }))} />
        </Form.Item>
        <Form.Item
          name="amount"
          label="Amount"
          rules={[{ required: true, type: 'number', min: 0, message: 'Enter an amount of 0 or more.' }]}
        >
          <InputNumber min={0} step={0.01} className="!w-full" />
        </Form.Item>
        <Space wrap size="large">
          <Form.Item name="interval" label="Interval">
            <Select
              className="min-w-32"
              options={[
                { value: 'month', label: 'Monthly' },
                { value: 'year', label: 'Yearly' },
              ]}
            />
          </Form.Item>
          <Form.Item name="intervalCount" label="Every (intervals)" rules={[{ type: 'number', min: 1, max: 36 }]}>
            <InputNumber min={1} max={36} precision={0} />
          </Form.Item>
        </Space>
        {add.isError ? <Alert type="error" showIcon role="alert" title={errorMessage(add.error)} /> : null}
      </Form>
    </Modal>
  );
}

/** `/admin/plans` — plan catalogue: create / edit / archive plans and add prices (platform admin). */
export function AdminPlansPage() {
  const { message, modal } = App.useApp();
  const { canManage } = usePlatformAccess();
  const [includeInactive, setIncludeInactive] = useState(false);
  const plans = useAdminPlans(includeInactive);
  const update = useUpdatePlan();
  useRedirectWhenUnauthenticated(plans.error);
  const [editing, setEditing] = useState<{ plan: AdminPlan | null } | null>(null);
  const [pricing, setPricing] = useState<AdminPlan | null>(null);

  const setActive = (plan: AdminPlan, isActive: boolean) =>
    modal.confirm({
      title: isActive ? `Restore ${plan.name}?` : `Archive ${plan.name}?`,
      content: isActive
        ? 'The plan becomes available again.'
        : 'The plan can no longer be chosen. Existing subscriptions keep running.',
      okText: isActive ? 'Restore plan' : 'Archive plan',
      okButtonProps: { danger: !isActive },
      onOk: () =>
        update.mutateAsync({ planId: plan.id, input: { isActive } }).then(
          () => void message.success(isActive ? `${plan.name} restored.` : `${plan.name} archived.`),
          (error: unknown) => void message.error(errorMessage(error)),
        ),
    });

  const columns: TableProps<AdminPlan>['columns'] = [
    {
      key: 'name',
      title: 'Plan',
      render: (_v, p) => (
        <div className="flex flex-col">
          <span className="font-medium">{p.name}</span>
          <code className="text-xs text-[var(--color-text-muted)]">{p.key}</code>
        </div>
      ),
    },
    {
      key: 'status',
      title: 'Status',
      render: (_v, p) => (
        <Space size={4} wrap>
          <Tag color={p.isActive ? 'green' : 'default'}>{p.isActive ? 'active' : 'archived'}</Tag>
          <Tag>{p.isPublic ? 'public' : 'private'}</Tag>
        </Space>
      ),
    },
    { key: 'trial', title: 'Trial', render: (_v, p) => (p.trialDays ? `${p.trialDays} days` : '—') },
    {
      key: 'prices',
      title: 'Prices',
      render: (_v, p) =>
        p.prices.length ? (
          <Space size={4} wrap>
            {p.prices.map((price) => (
              <Tag key={price.id} color={price.isActive ? 'blue' : 'default'}>
                {formatPrice(price)}
                {price.isActive ? '' : ' (inactive)'}
              </Tag>
            ))}
          </Space>
        ) : (
          '—'
        ),
    },
    { key: 'features', title: 'Features', render: (_v, p) => p.entitlements.filter((e) => e.enabled).length },
    ...(canManage
      ? [
          {
            key: 'actions',
            title: <span className="sr-only">Actions</span>,
            align: 'right' as const,
            render: (_v: unknown, p: AdminPlan) => (
              <Space size="small" wrap className="justify-end">
                <Button size="small" onClick={() => setEditing({ plan: p })} aria-label={`Edit ${p.name}`}>
                  Edit
                </Button>
                <Button size="small" onClick={() => setPricing(p)} aria-label={`Add price to ${p.name}`}>
                  Add price
                </Button>
                <Button
                  size="small"
                  danger={p.isActive}
                  onClick={() => setActive(p, !p.isActive)}
                  aria-label={`${p.isActive ? 'Archive' : 'Restore'} ${p.name}`}
                >
                  {p.isActive ? 'Archive' : 'Restore'}
                </Button>
              </Space>
            ),
          },
        ]
      : []),
  ];

  return (
    <div className="flex flex-col gap-6">
      <AdminPageHeader
        title="Plans"
        description="Plans, prices and entitlements offered to organizations."
        actions={
          canManage ? (
            <Button type="primary" onClick={() => setEditing({ plan: null })}>
              Create plan
            </Button>
          ) : null
        }
      />
      <Card>
        <div className="mb-4 flex items-center gap-2">
          <Switch checked={includeInactive} onChange={setIncludeInactive} aria-label="Show archived plans" />
          <span>Show archived plans</span>
        </div>
        {plans.isError ? <QueryError error={plans.error} retry={() => void plans.refetch()} /> : null}
        {plans.isPending ? (
          <LoadingSkeleton />
        ) : (
          <Table<AdminPlan>
            rowKey="id"
            size="small"
            aria-label="Plans"
            columns={columns}
            dataSource={plans.data ?? []}
            pagination={false}
            scroll={{ x: 'max-content' }}
            locale={{ emptyText: 'No plans yet.' }}
          />
        )}
      </Card>
      <PlanModal plan={editing?.plan ?? null} open={editing !== null} onClose={() => setEditing(null)} />
      <PriceModal plan={pricing} onClose={() => setPricing(null)} />
    </div>
  );
}
