'use client';

import {
  type CreateOrganizationRequest,
  createOrganizationRequestSchema,
  ORGANIZATION_SLUG_MAX_LENGTH,
  type Organization,
} from '@nexuscore/contracts';
import { Alert, Button, Form, Input } from 'antd';

import { errorMessage, fieldErrorsFrom, isApiErrorCode } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';

import { useCreateOrganization } from './api';

interface Values {
  name: string;
  slug?: string;
}

/** `POST /api/v1/orgs` — the slug is derived from the name when left empty (server-side). */
export function CreateOrganizationForm({ onCreated }: { onCreated: (organization: Organization) => void }) {
  const [form] = Form.useForm<Values>();
  const create = useCreateOrganization();

  const submit = ({ name, slug }: Values) => {
    const input: CreateOrganizationRequest = { name: name.trim(), ...(slug?.trim() ? { slug: slug.trim() } : {}) };
    create.mutate(input, {
      onSuccess: (organization) => onCreated(organization),
      onError: (error) => {
        if (isApiErrorCode(error, 'CONFLICT')) {
          form.setFields([{ name: 'slug', errors: ['This URL is already taken. Choose another one.'] }]);
          return;
        }
        form.setFields(fieldErrorsFrom(error, ['name', 'slug'] as const));
      },
    });
  };

  const showAlert = create.isError && !isApiErrorCode(create.error, 'CONFLICT');

  return (
    <div className="flex flex-col gap-3">
      {showAlert ? <Alert type="error" showIcon role="alert" title={errorMessage(create.error)} /> : null}
      <Form<Values>
        form={form}
        layout="vertical"
        requiredMark={false}
        disabled={create.isPending}
        onFinish={submit}
        aria-label="Create organization"
      >
        <Form.Item
          name="name"
          label="Organization name"
          rules={[zodRule(createOrganizationRequestSchema.shape.name, 'Name')]}
        >
          <Input autoComplete="organization" placeholder="Acme Inc." />
        </Form.Item>
        <Form.Item
          name="slug"
          label="URL (optional)"
          extra="Lower-case letters, digits and hyphens. Leave empty to derive it from the name."
          rules={[zodRule(createOrganizationRequestSchema.shape.slug, 'URL', { optional: true })]}
          normalize={(value: string) => value.toLowerCase()}
        >
          <Input
            prefix={<span className="text-[var(--color-text-muted)]">/o/</span>}
            maxLength={ORGANIZATION_SLUG_MAX_LENGTH}
            placeholder="acme"
          />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={create.isPending}>
          Create organization
        </Button>
      </Form>
    </div>
  );
}
