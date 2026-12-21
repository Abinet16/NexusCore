'use client';

import { Alert, Button, Skeleton, type SkeletonProps } from 'antd';

import { errorMessage } from '@/lib/error-messages';

/** Error state of a data-fetching view: an assertive alert with a Retry action (omit `retry` for none). */
export function QueryError({
  error,
  retry,
  className = '!mb-4',
}: {
  error: unknown;
  retry?: () => void;
  className?: string;
}) {
  return (
    <Alert
      type="error"
      showIcon
      role="alert"
      className={className}
      title={errorMessage(error)}
      action={
        retry ? (
          <Button size="small" onClick={retry}>
            Retry
          </Button>
        ) : undefined
      }
    />
  );
}

/** Loading state: a Skeleton announced to assistive technology as a busy status region. */
export function LoadingSkeleton({ label = 'Loading…', ...props }: SkeletonProps & { label?: string }) {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <span className="sr-only">{label}</span>
      <div aria-hidden="true">
        <Skeleton active {...props} />
      </div>
    </div>
  );
}
