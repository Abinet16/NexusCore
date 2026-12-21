'use client';

import {
  createRoleRequestSchema,
  type PermissionDefinition,
  type Role,
  ROLE_DESCRIPTION_MAX_LENGTH,
} from '@nexuscore/contracts';
import { Alert, App, Button, Drawer, Form, Input, Space, Tag, Typography } from 'antd';
import { useRef, useState } from 'react';

import { errorMessage, fieldErrorsFrom } from '@/lib/error-messages';
import { zodRule } from '@/lib/form-rules';

import { useWorkspace } from '../workspace/workspace-context';
import { useCreateRole, useSaveRole } from './api';
import { PermissionMatrix } from './permission-matrix';

interface Values {
  key: string;
  name: string;
  description?: string;
}

const sameKeys = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().every((key, i) => key === [...b].sort()[i]);

/** `name` → suggested key (`Support Agent` → `support-agent`). */
const suggestKey = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

/**
 * Create / edit / view a role. System roles are read-only (409 `system_role_immutable` server-side);
 * custom roles: name + description (PATCH) and the permission matrix (PUT). `mode = 'create'` posts a new
 * custom role. Render it per opened role (`key`), it seeds its state from the props once.
 */
export function RoleEditor({
  open,
  mode,
  role,
  catalog,
  canManage,
  onClose,
}: {
  open: boolean;
  mode: 'create' | 'edit';
  role: Role | null;
  catalog: PermissionDefinition[];
  canManage: boolean;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const { organization, context } = useWorkspace();
  const [form] = Form.useForm<Values>();
  // the key follows the name until the user edits it
  const keyEdited = useRef(false);
  // mounted per opened role (the parent keys it), so props only seed the initial state
  const [permissionKeys, setPermissionKeys] = useState<string[]>(() => (role ? [...role.permissionKeys].sort() : []));
  const create = useCreateRole(organization.id);
  const save = useSaveRole(organization.id);
  const readOnly = !canManage || Boolean(role?.isSystem);
  const pending = create.isPending || save.isPending;
  const error = create.error ?? save.error;

  const onFinish = (values: Values) => {
    const description = values.description?.trim() ?? '';
    if (mode === 'create') {
      create.mutate(
        {
          key: values.key.trim(),
          name: values.name.trim(),
          ...(description ? { description } : {}),
          permissionKeys,
        },
        {
          onSuccess: (created) => {
            void message.success(`Role “${created.name}” created.`);
            onClose();
          },
          onError: (err) => form.setFields(fieldErrorsFrom(err, ['key', 'name', 'description'] as const)),
        },
      );
      return;
    }
    if (!role) return;
    const detailsChanged = values.name.trim() !== role.name || description !== (role.description ?? '');
    const permissionsChanged = !sameKeys(permissionKeys, role.permissionKeys);
    if (!detailsChanged && !permissionsChanged) {
      onClose();
      return;
    }
    save.mutate(
      {
        roleId: role.id,
        ...(detailsChanged ? { details: { name: values.name.trim(), description: description || null } } : {}),
        ...(permissionsChanged ? { permissionKeys } : {}),
      },
      {
        onSuccess: () => {
          void message.success(`Role “${values.name.trim()}” saved.`);
          onClose();
        },
        onError: (err) => form.setFields(fieldErrorsFrom(err, ['name', 'description'] as const)),
      },
    );
  };

  const title =
    mode === 'create' ? 'Create role' : readOnly ? `Role · ${role?.name ?? ''}` : `Edit role · ${role?.name ?? ''}`;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={title}
      size="min(760px, 100vw)"
      destroyOnHidden
      footer={
        readOnly ? null : (
          <Space className="flex justify-end">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="primary" loading={pending} onClick={() => form.submit()}>
              {mode === 'create' ? 'Create role' : 'Save changes'}
            </Button>
          </Space>
        )
      }
    >
      <div className="flex flex-col gap-4">
        {role?.isSystem ? (
          <Alert
            type="info"
            showIcon
            title="System role"
            description="System roles are defined by the platform and cannot be changed. Create a custom role to tailor permissions."
          />
        ) : null}
        {error ? (
          <Alert
            type="error"
            showIcon
            role="alert"
            title={errorMessage(error, { CONFLICT: 'A role with this key already exists.' })}
          />
        ) : null}
        <Form<Values>
          form={form}
          layout="vertical"
          requiredMark={false}
          disabled={readOnly || pending}
          onFinish={onFinish}
          aria-label={title}
          initialValues={{ key: role?.key ?? '', name: role?.name ?? '', description: role?.description ?? '' }}
          onValuesChange={(changed: Partial<Values>) => {
            if (changed.key !== undefined) keyEdited.current = true;
            if (mode === 'create' && changed.name !== undefined && !keyEdited.current) {
              form.setFieldValue('key', suggestKey(changed.name));
            }
          }}
        >
          <Form.Item name="name" label="Name" rules={[zodRule(createRoleRequestSchema.shape.name, 'Name')]}>
            <Input maxLength={100} />
          </Form.Item>
          {mode === 'create' ? (
            <Form.Item
              name="key"
              label="Key"
              extra="Lower-case identifier, e.g. support-agent. Cannot be changed later."
              rules={[zodRule(createRoleRequestSchema.shape.key, 'Key')]}
            >
              <Input maxLength={48} className="font-mono" />
            </Form.Item>
          ) : (
            <Typography.Paragraph type="secondary">
              Key: <Tag className="font-mono">{role?.key}</Tag>
            </Typography.Paragraph>
          )}
          <Form.Item name="description" label="Description (optional)">
            <Input.TextArea rows={2} maxLength={ROLE_DESCRIPTION_MAX_LENGTH} showCount />
          </Form.Item>
        </Form>
        <div>
          <Typography.Title level={3} className="!text-base">
            Permissions ({permissionKeys.length})
          </Typography.Title>
          <PermissionMatrix
            catalog={catalog}
            value={permissionKeys}
            onChange={setPermissionKeys}
            readOnly={readOnly || pending}
            grantable={context.permissions}
          />
        </div>
      </div>
    </Drawer>
  );
}
