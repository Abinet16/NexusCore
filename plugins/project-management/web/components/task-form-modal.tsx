import { Alert, DatePicker, Form, Input, Modal, Select } from 'antd';
import { useEffect } from 'react';

import { type Assignee, pmErrorMessage, useCreateTask } from '../api';

interface Values {
  title: string;
  description?: string;
  status?: string;
  assigneeUserId?: string;
  /** antd's date value (dayjs) — only `toISOString` is used. */
  dueAt?: { toISOString(): string } | null;
}

export function TaskFormModal({
  orgId,
  projectId,
  open,
  statuses,
  assignees,
  onClose,
}: {
  orgId: string;
  projectId: string;
  open: boolean;
  statuses: string[];
  assignees: Assignee[] | undefined;
  onClose: () => void;
}) {
  const [form] = Form.useForm<Values>();
  const create = useCreateTask(orgId, projectId);

  useEffect(() => {
    if (open) {
      form.resetFields();
      if (statuses[0]) form.setFieldsValue({ status: statuses[0] });
      create.reset();
    }
  }, [open]);

  const submit = async (v: Values) => {
    const description = v.description?.trim();
    await create.mutateAsync({
      title: v.title,
      ...(description ? { description } : {}),
      ...(v.status ? { status: v.status } : {}),
      ...(v.assigneeUserId ? { assigneeUserId: v.assigneeUserId } : {}),
      ...(v.dueAt ? { dueAt: v.dueAt.toISOString() } : {}),
    });
    onClose();
  };

  return (
    <Modal
      open={open}
      title="New task"
      okText="Create task"
      confirmLoading={create.isPending}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
      forceRender
    >
      {create.isError ? (
        <Alert type="error" showIcon role="alert" title={pmErrorMessage(create.error)} style={{ marginBottom: 16 }} />
      ) : null}
      <Form form={form} layout="vertical" onFinish={(v) => void submit(v).catch(() => undefined)} requiredMark={false}>
        <Form.Item
          name="title"
          label="Title"
          rules={[{ required: true, whitespace: true, message: 'Enter a title' }, { max: 200 }]}
        >
          <Input autoFocus maxLength={200} />
        </Form.Item>
        <Form.Item name="description" label="Description" rules={[{ max: 4000 }]}>
          <Input.TextArea rows={3} maxLength={4000} />
        </Form.Item>
        <Form.Item name="status" label="Status">
          <Select options={statuses.map((s) => ({ value: s, label: labelOf(s) }))} />
        </Form.Item>
        {assignees ? (
          <Form.Item name="assigneeUserId" label="Assignee">
            <Select
              allowClear
              showSearch
              optionFilterProp="label"
              placeholder="Unassigned"
              options={assignees.map((a) => ({ value: a.userId, label: a.name }))}
            />
          </Form.Item>
        ) : null}
        <Form.Item name="dueAt" label="Due date">
          <DatePicker style={{ width: '100%' }} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

export const labelOf = (status: string) => status.replace(/[_-]+/g, ' ').replace(/^./, (c) => c.toUpperCase());
