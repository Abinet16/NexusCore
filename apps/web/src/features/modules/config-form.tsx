'use client';

import type { JsonSchemaObject } from '@nexuscore/contracts';
import { Alert, App, Button, Form, Input, InputNumber, Select, Switch } from 'antd';
import { useMemo, useState } from 'react';

import { ApiError } from '@/lib/api-client';
import { errorMessage } from '@/lib/error-messages';

import { useConfigureModule } from './api';
import { type ConfigField, ConfigJsonError, fieldsFromSchema, fromFormValues, toFormValues } from './config-schema';

type FormValues = Record<string, unknown>;

function control(field: ConfigField, disabled: boolean) {
  switch (field.kind) {
    case 'switch':
      return <Switch disabled={disabled} />;
    case 'number':
      return (
        <InputNumber
          className="!w-full"
          disabled={disabled}
          {...(field.min !== undefined ? { min: field.min } : {})}
          {...(field.max !== undefined ? { max: field.max } : {})}
          {...(field.integer ? { precision: 0 } : {})}
        />
      );
    case 'select':
      return <Select disabled={disabled} options={field.options ?? []} allowClear={!field.required} />;
    case 'tags':
      return <Select mode="tags" disabled={disabled} tokenSeparators={[',']} open={false} suffix={null} />;
    case 'textarea':
      return (
        <Input.TextArea disabled={disabled} rows={4} {...(field.maxLength ? { maxLength: field.maxLength } : {})} />
      );
    case 'json':
      return <Input.TextArea disabled={disabled} rows={5} className="!font-mono" spellCheck={false} />;
    default:
      return <Input disabled={disabled} {...(field.maxLength ? { maxLength: field.maxLength } : {})} />;
  }
}

function rulesOf(field: ConfigField) {
  const rules: NonNullable<React.ComponentProps<typeof Form.Item>['rules']> = [];
  if (field.required && field.kind !== 'switch')
    rules.push({
      required: true,
      message: `${field.label} is required.`,
      ...(field.kind === 'text' ? { whitespace: true } : {}),
    });
  if (field.kind === 'text' || field.kind === 'textarea') {
    if (field.minLength !== undefined)
      rules.push({ min: field.minLength, message: `${field.label} must be at least ${field.minLength} characters.` });
    if (field.maxLength !== undefined)
      rules.push({ max: field.maxLength, message: `${field.label} must be at most ${field.maxLength} characters.` });
  }
  if (field.kind === 'tags' && field.itemType === 'number')
    rules.push({
      validator: (_r, v: unknown) =>
        Array.isArray(v) && v.some((x) => Number.isNaN(Number(x)))
          ? Promise.reject(new Error(`${field.label} must contain only numbers.`))
          : Promise.resolve(),
    });
  if (field.kind === 'json')
    rules.push({
      validator: (_r, v: unknown) => {
        if (v === undefined || v === '') return Promise.resolve();
        try {
          JSON.parse(String(v));
          return Promise.resolve();
        } catch {
          return Promise.reject(new Error(`${field.label} must be valid JSON.`));
        }
      },
    });
  return rules;
}

/** `VALIDATION_FAILED` details of the configure endpoint (`values.<field>`) → form field errors. */
function serverFieldErrors(error: unknown, fields: ConfigField[]) {
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION_FAILED') return [];
  const names = new Set(fields.map((f) => f.name));
  const byField = new Map<string, string[]>();
  for (const d of error.details) {
    const name = d.field?.replace(/^values\./, '').split(/[.[]/)[0];
    if (name && names.has(name)) byField.set(name, [...(byField.get(name) ?? []), d.message]);
  }
  return [...byField].map(([name, errors]) => ({ name, errors }));
}

/**
 * Configuration form generated from a module manifest's `configurationSchema`. Validates client-side
 * (required, length, range, JSON) and maps server `VALIDATION_FAILED` details back onto the fields.
 */
export function ModuleConfigForm({
  orgId,
  moduleKey,
  schema,
  values,
  canManage,
  onSaved,
}: {
  orgId: string;
  moduleKey: string;
  schema: JsonSchemaObject | null;
  values: Record<string, unknown>;
  canManage: boolean;
  onSaved?: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const save = useConfigureModule(orgId);
  const [formError, setFormError] = useState<string | null>(null);
  const fields = useMemo(() => fieldsFromSchema(schema), [schema]);
  const initial = useMemo(() => toFormValues(fields, values), [fields, values]);

  if (fields.length === 0) return <Alert type="info" showIcon title="This module has no configurable settings." />;

  const submit = (formValues: FormValues) => {
    setFormError(null);
    let payload: Record<string, unknown>;
    try {
      payload = fromFormValues(fields, formValues, values);
    } catch (error) {
      if (error instanceof ConfigJsonError) {
        form.setFields([{ name: error.field, errors: ['Must be valid JSON.'] }]);
        return;
      }
      throw error;
    }
    for (const f of fields)
      if (f.kind === 'tags' && f.itemType === 'number' && Array.isArray(payload[f.name]))
        payload[f.name] = (payload[f.name] as unknown[]).map(Number);
    save.mutate(
      { key: moduleKey, values: payload },
      {
        onSuccess: () => {
          void message.success('Configuration saved.');
          onSaved?.();
        },
        onError: (error) => {
          const fieldErrors = serverFieldErrors(error, fields);
          if (fieldErrors.length) form.setFields(fieldErrors);
          else setFormError(errorMessage(error));
        },
      },
    );
  };

  return (
    <Form
      form={form}
      layout="vertical"
      initialValues={initial}
      onFinish={submit}
      disabled={!canManage}
      requiredMark="optional"
      aria-label={`${moduleKey} configuration`}
    >
      {formError ? <Alert type="error" showIcon role="alert" className="!mb-4" title={formError} /> : null}
      {fields.map((field) => (
        <Form.Item
          key={field.name}
          name={field.name}
          label={field.label}
          {...(field.description ? { extra: field.description } : {})}
          {...(field.kind === 'switch' ? { valuePropName: 'checked' } : {})}
          rules={rulesOf(field)}
        >
          {control(field, !canManage)}
        </Form.Item>
      ))}
      {canManage ? (
        <Button type="primary" htmlType="submit" loading={save.isPending}>
          Save configuration
        </Button>
      ) : (
        <Alert type="info" showIcon title="You can view this configuration but not change it." />
      )}
    </Form>
  );
}
