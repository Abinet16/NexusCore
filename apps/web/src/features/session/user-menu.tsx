'use client';

import { Avatar, Button, Dropdown, type MenuProps } from 'antd';
import { useRouter } from 'next/navigation';

import { useMe } from '../organizations/api';
import { ORGANIZATION_PICKER_PATH } from './post-login';
import { useSignOut } from './use-session-actions';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || '?';

/** Header user menu: identity, organizations, sign out. */
export function UserMenu() {
  const router = useRouter();
  const me = useMe();
  const { signOut, pending } = useSignOut();
  const name = me.data?.user.name ?? '';
  const email = me.data?.user.email ?? '';

  const items: MenuProps['items'] = [
    {
      key: 'identity',
      disabled: true,
      label: (
        <div className="flex flex-col py-1 text-[var(--color-text)]">
          <span className="font-medium">{name || 'Signed in'}</span>
          {email ? <span className="text-xs text-[var(--color-text-muted)]">{email}</span> : null}
        </div>
      ),
    },
    { type: 'divider' },
    { key: 'organizations', label: 'All organizations' },
    ...(me.data && me.data.platformRole !== 'user' ? [{ key: 'admin', label: 'Platform administration' }] : []),
    { key: 'settings', label: 'Account settings' },
    { key: 'sign-out', label: 'Sign out', danger: true },
  ];

  const onClick: MenuProps['onClick'] = ({ key }) => {
    if (key === 'organizations') router.push(ORGANIZATION_PICKER_PATH);
    if (key === 'admin') router.push('/admin/organizations');
    if (key === 'settings') router.push('/settings');
    if (key === 'sign-out') void signOut();
  };

  return (
    <Dropdown menu={{ items, onClick }} trigger={['click']} placement="bottomRight">
      <Button type="text" className="!flex items-center gap-2 !px-2" loading={pending} aria-label="Account menu">
        <Avatar size="small" className="!bg-[var(--color-brand)]" src={me.data?.user.image ?? undefined} alt="">
          {initials(name)}
        </Avatar>
        <span className="hidden max-w-40 truncate sm:inline">{name}</span>
      </Button>
    </Dropdown>
  );
}
