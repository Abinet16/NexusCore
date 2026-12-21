import { Alert, Form, Input, Modal } from 'antd';
import { useEffect } from 'react';

import type { ProjectView } from '../../shared/types';
import { pmErrorMessage, useCreateProject, useUpdateProject } from '../api';

interface Values {
  name: string;
  description?: string;
}

/** Create (no `project`) or edit (with `project`) a project. */
export function ProjectFormModal({
  orgId,
  open,
  project,
  onClose,
}: {
  orgId: string;
  open: boolean;
  project?: ProjectView | undefined;
  onClose: () => void;
}) {
  const [form] = Form.useForm<Values>();
  const create = useCreateProject(orgId);
  const update = useUpdateProject(orgId);
  const mutation = project ? update : create;

  useEffect(() => {
    if (open) {
      form.setFieldsValue({ name: project?.name ?? '', description: project?.description ?? '' });
      mutation.reset();
    }
  }, [open, project?.id]);

  const submit = async (values: Values) => {
    const description = values.description?.trim() ?? '';
    if (project) await update.mutateAsync({ id: project.id, name: values.name, description: description || null });
    else await create.mutateAsync({ name: values.name, ...(description ? { description } : {}) });
    onClose();
  };

  return (
    <Modal
      open={open}
      title={project ? 'Edit project' : 'New project'}
      okText={project ? 'Save' : 'Create project'}
      confirmLoading={mutation.isPending}
      onCancel={onClose}
      onOk={() => form.submit()}
      destroyOnHidden
      forceRender
    >
      {mutation.isError ? (
        <Alert type="error" showIcon role="alert" title={pmErrorMessage(mutation.error)} style={{ marginBottom: 16 }} />
      ) : null}
      <Form form={form} layout="vertical" onFinish={(v) => void submit(v).catch(() => undefined)} requiredMark={false}>
        <Form.Item
          name="name"
          label="Name"
          rules={[{ required: true, whitespace: true, message: 'Enter a project name' }, { max: 120 }]}
        >
          <Input autoFocus maxLength={120} />
        </Form.Item>
        <Form.Item name="description" label="Description" rules={[{ max: 2000 }]}>
          <Input.TextArea rows={3} maxLength={2000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
