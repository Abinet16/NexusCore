'use client';

import { Alert, Card, Col, Row } from 'antd';
import { Component, type ErrorInfo, type ReactNode } from 'react';

import { checkPermission } from '../authorization/permissions';
import { MODULE_WIDGETS } from '../modules/widget-registry';
import { useWorkspace } from './workspace-context';

/** Isolates a throwing widget: it shows a small notice instead of taking the dashboard down. */
export class WidgetErrorBoundary extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`Dashboard widget "${this.props.title}" failed`, error, info.componentStack);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return <Alert type="warning" showIcon role="alert" title={`${this.props.title} could not be displayed`} />;
  }
}

/** Widgets of the workspace's active modules, filtered by each widget's required permissions. */
export function DashboardWidgets() {
  const { organization, context } = useWorkspace();
  const entries = context.modules
    .filter((m) => m.status === 'active')
    .flatMap((m) =>
      (MODULE_WIDGETS[m.key] ?? [])
        .filter((w) => (w.requiredPermissions ?? []).every((p) => checkPermission(context, { permission: p as never })))
        .map((w) => ({ module: m, widget: w })),
    );
  if (entries.length === 0) return null;

  return (
    <Row gutter={[16, 16]} data-testid="dashboard-widgets">
      {entries.map(({ module, widget }) => {
        const Widget = widget.component;
        return (
          <Col key={`${module.key}:${widget.key}`} xs={24} lg={12}>
            <Card title={module.name} size="small" data-testid={`widget-${module.key}-${widget.key}`}>
              <WidgetErrorBoundary title={`${module.name} widget`}>
                <Widget orgId={organization.id} orgSlug={organization.slug} moduleKey={module.key} />
              </WidgetErrorBoundary>
            </Card>
          </Col>
        );
      })}
    </Row>
  );
}
