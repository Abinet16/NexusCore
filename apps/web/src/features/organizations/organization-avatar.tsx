import { Avatar } from 'antd';

/** Logo or initial of an organization. */
export function OrganizationAvatar({
  name,
  logoUrl,
  size = 'medium',
}: {
  name: string;
  logoUrl?: string | null;
  size?: 'small' | 'medium' | 'large';
}) {
  return (
    <Avatar shape="square" size={size} src={logoUrl ?? undefined} className="!bg-[var(--color-brand)]" alt="">
      {name.trim().charAt(0).toUpperCase() || '?'}
    </Avatar>
  );
}
