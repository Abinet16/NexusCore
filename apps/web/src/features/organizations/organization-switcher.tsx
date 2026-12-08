'use client';

import type { MyOrganization } from '@nexuscore/contracts';
import { Button, Dropdown, type MenuProps } from 'antd';
import { useRouter } from 'next/navigation';

import { rememberLastOrganization } from '@/lib/last-organization';

import { ORGANIZATION_PICKER_PATH, workspacePath } from '../session/post-login';
import { OrganizationAvatar } from './organization-avatar';

/** Header organization switcher (ACTIVE memberships from `GET /me/organizations`). */
export function OrganizationSwitcher({
  current,
  organizations,
}: {
  current: MyOrganization;
  organizations: readonly MyOrganization[];
}) {
  const router = useRouter();

  const items: MenuProps['items'] = [
    {
      type: 'group',
      label: 'Switch organization',
      children: organizations.map((org) => ({
        key: `org:${org.slug}`,
        icon: <OrganizationAvatar name={org.name} logoUrl={org.logoUrl} size="small" />,
        label: org.name,
      })),
    },
    { type: 'divider' },
    { key: 'all', label: 'All organizations' },
    { key: 'create', label: 'Create organization' },
  ];

  const onClick: MenuProps['onClick'] = ({ key }) => {
    if (key.startsWith('org:')) {
      const slug = key.slice(4);
      rememberLastOrganization(slug);
      router.push(workspacePath(slug));
    } else {
      router.push(ORGANIZATION_PICKER_PATH);
    }
  };

  return (
    <Dropdown
      menu={{ items, onClick, selectable: true, selectedKeys: [`org:${current.slug}`] }}
      trigger={['click']}
      placement="bottomLeft"
    >
      <Button type="text" className="!flex max-w-64 items-center gap-2 !px-2" aria-label="Switch organization">
        <OrganizationAvatar name={current.name} logoUrl={current.logoUrl} size="small" />
        <span className="truncate font-medium" data-testid="current-organization">
          {current.name}
        </span>
        <span aria-hidden className="text-[var(--color-text-muted)]">
          ▾
        </span>
      </Button>
    </Dropdown>
  );
}
