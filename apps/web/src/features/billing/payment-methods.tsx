'use client';

import { CORE_PERMISSIONS, type PaymentMethodView } from '@nexuscore/contracts';
import { App, Button, Card, Popconfirm, Table, Tag } from 'antd';
import { QueryError } from '@/components/query-state';

import { errorMessage } from '@/lib/error-messages';

import { PermissionGate } from '../authorization/permission-gate';
import { useWorkspace } from '../workspace/workspace-context';
import { usePaymentMethods, useRemovePaymentMethod, useSetDefaultPaymentMethod, useSetupPaymentMethod } from './api';
import { redirectTo } from './redirect';

const label = (m: PaymentMethodView) => `${m.brand ?? m.type} •••• ${m.last4 ?? '????'}`;

export function PaymentMethodsSection() {
  const { organization } = useWorkspace();
  const orgId = organization.id;
  const { message } = App.useApp();
  const methods = usePaymentMethods(orgId);
  const setup = useSetupPaymentMethod(orgId);
  const setDefault = useSetDefaultPaymentMethod(orgId);
  const remove = useRemovePaymentMethod(orgId);

  const run = (p: Promise<unknown>, ok: string) =>
    p.then(
      () => void message.success(ok),
      (error: unknown) => void message.error(errorMessage(error)),
    );

  return (
    <Card
      title="Payment methods"
      extra={
        <PermissionGate permission={CORE_PERMISSIONS.BILLING_MANAGE}>
          <Button
            loading={setup.isPending}
            onClick={() =>
              setup.mutateAsync().then(
                (res) =>
                  res.setupUrl
                    ? redirectTo(res.setupUrl)
                    : void message.error('This payment provider does not offer a hosted setup page.'),
                (error: unknown) => void message.error(errorMessage(error)),
              )
            }
          >
            Add payment method
          </Button>
        </PermissionGate>
      }
    >
      {methods.isError ? <QueryError error={methods.error} retry={() => void methods.refetch()} /> : null}
      <Table<PaymentMethodView>
        aria-label="Payment methods"
        scroll={{ x: 'max-content' }}
        rowKey="id"
        size="small"
        pagination={false}
        loading={methods.isPending}
        dataSource={methods.data ?? []}
        locale={{ emptyText: 'No saved payment methods.' }}
        columns={[
          {
            title: 'Method',
            key: 'method',
            render: (_: unknown, m) => (
              <span>
                {label(m)} {m.isDefault ? <Tag color="blue">Default</Tag> : null}
                {m.status === 'expired' ? <Tag color="red">Expired</Tag> : null}
              </span>
            ),
          },
          {
            title: 'Expires',
            key: 'exp',
            render: (_: unknown, m) =>
              m.expMonth && m.expYear ? `${String(m.expMonth).padStart(2, '0')}/${m.expYear}` : '—',
          },
          {
            title: 'Actions',
            key: 'actions',
            render: (_: unknown, m) => (
              <PermissionGate permission={CORE_PERMISSIONS.BILLING_MANAGE}>
                <div className="flex gap-2">
                  {m.isDefault ? null : (
                    <Button
                      size="small"
                      loading={setDefault.isPending && setDefault.variables === m.id}
                      onClick={() => void run(setDefault.mutateAsync(m.id), 'Default payment method updated.')}
                    >
                      Set default
                    </Button>
                  )}
                  <Popconfirm
                    title="Remove this payment method?"
                    okText="Remove"
                    okButtonProps={{ danger: true }}
                    onConfirm={() => run(remove.mutateAsync(m.id), 'Payment method removed.')}
                  >
                    <Button size="small" danger>
                      Remove
                    </Button>
                  </Popconfirm>
                </div>
              </PermissionGate>
            ),
          },
        ]}
      />
    </Card>
  );
}
