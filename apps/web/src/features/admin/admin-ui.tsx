'use client';

import type { UseQueryResult } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Modal, Table, type TableProps, Typography } from 'antd';
import type { ReactNode } from 'react';

import { errorMessage } from '@/lib/error-messages';

import type { Page } from './api';
import { usePlatformAccess } from './access';

export const SHORT_ID = (value: string) => value.slice(0, 8);

/** Page heading + optional actions + the read-only notice for platform support. */
export function AdminPageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  const { canManage } = usePlatformAccess();
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Typography.Title level={2} className="!mb-1">
            {title}
          </Typography.Title>
          {description ? <Typography.Text type="secondary">{description}</Typography.Text> : null}
        </div>
        {actions}
      </div>
      {!canManage ? (
        <Alert
          type="info"
          showIcon
          title="You have read-only access (platform support). Changes need a platform administrator."
        />
      ) : null}
    </div>
  );
}

export function QueryError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <Alert
      type="error"
      showIcon
      role="alert"
      className="!mb-4"
      title={errorMessage(error)}
      action={
        <Button size="small" onClick={retry}>
          Retry
        </Button>
      }
    />
  );
}

/** Paged table (`[page]` envelope) with loading, empty and error+retry states. */
export function AdminTable<T extends object>({
  query,
  columns,
  rowKey,
  page,
  pageSize,
  onPageChange,
  onRowClick,
  emptyText,
  label,
}: {
  query: UseQueryResult<Page<T>>;
  columns: TableProps<T>['columns'];
  rowKey: keyof T & string;
  page: number;
  pageSize: number;
  onPageChange: (page: number, pageSize: number) => void;
  onRowClick?: (row: T) => void;
  emptyText: string;
  label: string;
}) {
  return (
    <>
      {query.isError ? <QueryError error={query.error} retry={() => void query.refetch()} /> : null}
      <Table<T>
        rowKey={rowKey}
        size="small"
        aria-label={label}
        columns={columns ?? []}
        dataSource={query.data?.items ?? []}
        loading={query.isPending || query.isPlaceholderData}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText }}
        {...(onRowClick
          ? { onRow: (row: T) => ({ onClick: () => onRowClick(row), className: 'cursor-pointer' }) }
          : {})}
        pagination={{
          current: query.data?.pagination.page ?? page,
          pageSize: query.data?.pagination.pageSize ?? pageSize,
          total: query.data?.pagination.totalItems ?? 0,
          showSizeChanger: false,
          hideOnSinglePage: true,
          onChange: onPageChange,
        }}
      />
    </>
  );
}

/** Confirm dialog that collects a reason (required unless `optional`) before running a mutation. */
export function ReasonModal({
  open,
  title,
  description,
  okText,
  optional = false,
  pending,
  error,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  title: string;
  description: string;
  okText: string;
  optional?: boolean;
  pending: boolean;
  error: unknown;
  onCancel: () => void;
  onSubmit: (reason: string) => void;
}) {
  const [form] = Form.useForm<{ reason?: string }>();
  return (
    <Modal
      open={open}
      title={title}
      okText={okText}
      okButtonProps={{ danger: true, loading: pending }}
      onCancel={onCancel}
      onOk={() => form.submit()}
      destroyOnHidden
    >
      <Typography.Paragraph type="secondary">{description}</Typography.Paragraph>
      <Form form={form} layout="vertical" preserve={false} onFinish={({ reason }) => onSubmit((reason ?? '').trim())}>
        <Form.Item
          name="reason"
          label={optional ? 'Reason (optional)' : 'Reason'}
          rules={[
            ...(optional ? [] : [{ required: true, whitespace: true, message: 'A reason is required.' }]),
            { max: 500, message: 'At most 500 characters.' },
          ]}
        >
          <Input.TextArea rows={3} maxLength={500} showCount />
        </Form.Item>
      </Form>
      {error ? <Alert type="error" showIcon role="alert" title={errorMessage(error)} /> : null}
    </Modal>
  );
}
