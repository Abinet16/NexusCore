'use client';

import { CORE_PERMISSIONS } from '@nexuscore/contracts';
import { Alert, Breadcrumb, Button, Result, Typography } from 'antd';
import Link from 'next/link';

import { useEntitlement } from '../billing/use-entitlement';
import { usePermission } from '../authorization/use-permission';
import { workspacePath } from '../session/post-login';
import { useWorkspace } from '../workspace/workspace-context';
import { MODULE_VIEWS } from './module-registry';

/**
 * Host shell for `/o/[orgSlug]/m/[moduleKey]/**`. Resolves the module from the workspace context and mirrors
 * the API's ModuleActiveGuard answers (UX only — module API routes enforce them): not installed → 404,
 * not active → 403 `MODULE_NOT_ACTIVE`, plan lost → 403 `ENTITLEMENT_REQUIRED`.
 */
export function ModuleHost({ moduleKey, path = [] }: { moduleKey: string; path?: string[] }) {
  const { organization, context } = useWorkspace();
  const canManage = usePermission(CORE_PERMISSIONS.MODULES_MANAGE);
  const entitlement = useEntitlement(`module.${moduleKey}`);
  const base = workspacePath(organization.slug);
  const installation = context.modules.find((m) => m.key === moduleKey);

  if (!installation || installation.status === 'uninstalled') {
    return (
      <Result
        status="404"
        title="Module not found"
        subTitle="This module is not installed in this organization."
        extra={
          <Button type="primary" href={`${base}/modules`}>
            Browse the marketplace
          </Button>
        }
      />
    );
  }

  if (installation.status !== 'active') {
    const disabled = installation.status === 'inactive';
    return (
      <Result
        status="403"
        title={disabled ? `${installation.name} is disabled` : `${installation.name} is not available`}
        subTitle={
          disabled
            ? 'This module is installed but not active. Enable it to use it.'
            : `This module is currently ${installation.status}. Try again in a moment.`
        }
        extra={
          canManage ? (
            <Button type="primary" href={`${base}/modules/installed`}>
              Manage installed modules
            </Button>
          ) : null
        }
      />
    );
  }

  if (entitlement === 'disabled') {
    return (
      <Result
        status="403"
        title="Not included in your plan"
        subTitle={`${installation.name} requires a plan that includes it.`}
        extra={
          <Button type="primary" href={`${base}/billing`}>
            View plans
          </Button>
        }
      />
    );
  }

  const View = MODULE_VIEWS[moduleKey];
  return (
    <div className="flex flex-col gap-4" data-testid="module-host">
      <Breadcrumb
        items={[
          { title: <Link href={`${base}/modules/installed`}>Modules</Link> },
          { title: installation.name },
          ...path.map((segment) => ({ title: segment })),
        ]}
      />
      <Typography.Title level={1} className="!m-0 !text-2xl">
        {installation.name}
      </Typography.Title>
      {View ? (
        <View orgId={organization.id} orgSlug={organization.slug} moduleKey={moduleKey} path={path} />
      ) : (
        <Alert
          type="info"
          showIcon
          title="This module has no web interface yet"
          description={`${installation.name} (v${installation.version}) is active. Its pages will appear here once the module provides a web UI${
            path.length ? ` — requested: /${path.join('/')}` : ''
          }.`}
        />
      )}
    </div>
  );
}
