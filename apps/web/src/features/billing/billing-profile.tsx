'use client';

import { CORE_PERMISSIONS, type BillingProfileInput, type BillingProfileView } from '@nexuscore/contracts';
import { App, Button, Card, Form, Input } from 'antd';
import { LoadingSkeleton, QueryError } from '@/components/query-state';

import { errorMessage } from '@/lib/error-messages';

import { usePermission } from '../authorization/use-permission';
import { useWorkspace } from '../workspace/workspace-context';
import { useBillingProfile, useUpdateBillingProfile } from './api';

type TextField = Exclude<keyof BillingProfileView, 'taxExempt'>;
const FIELDS: { name: TextField; label: string }[] = [
  { name: 'legalName', label: 'Legal name' },
  { name: 'email', label: 'Billing email' },
  { name: 'addressLine1', label: 'Address line 1' },
  { name: 'addressLine2', label: 'Address line 2' },
  { name: 'city', label: 'City' },
  { name: 'region', label: 'Region' },
  { name: 'postalCode', label: 'Postal code' },
  { name: 'country', label: 'Country (ISO code, e.g. US)' },
  { name: 'taxId', label: 'Tax ID' },
];

export function BillingProfileForm() {
  const { organization } = useWorkspace();
  const { message } = App.useApp();
  const canManage = usePermission(CORE_PERMISSIONS.BILLING_MANAGE);
  const profile = useBillingProfile(organization.id);
  const update = useUpdateBillingProfile(organization.id);
  const [form] = Form.useForm<Record<TextField, string | null>>();

  const onFinish = (values: Record<TextField, string | null | undefined>) => {
    const input: Record<string, string | null> = {};
    for (const { name } of FIELDS) {
      const v = values[name]?.trim();
      input[name] = v ? (name === 'country' ? v.toUpperCase() : v) : null;
    }
    return update.mutateAsync(input as BillingProfileInput).then(
      () => void message.success('Billing profile saved.'),
      (error: unknown) => void message.error(errorMessage(error)),
    );
  };

  return (
    <Card title="Billing profile">
      {profile.isPending ? <LoadingSkeleton /> : null}
      {profile.isError ? <QueryError error={profile.error} retry={() => void profile.refetch()} /> : null}
      {profile.data ? (
        <Form
          form={form}
          layout="vertical"
          // re-seed when the server copy changes
          key={JSON.stringify(profile.data)}
          initialValues={profile.data}
          disabled={!canManage}
          onFinish={onFinish}
        >
          {FIELDS.map(({ name, label }) => (
            <Form.Item key={name} name={name} label={label}>
              <Input readOnly={!canManage} />
            </Form.Item>
          ))}
          <Form.Item label="Tax exempt">
            <span data-testid="tax-exempt">{profile.data.taxExempt ? 'Yes' : 'No'}</span>
            <span className="ml-2 text-xs text-gray-500">Managed by the platform.</span>
          </Form.Item>
          {canManage ? (
            <Button type="primary" htmlType="submit" loading={update.isPending}>
              Save profile
            </Button>
          ) : null}
        </Form>
      ) : null}
    </Card>
  );
}
