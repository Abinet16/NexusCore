import type { Metadata } from 'next';

import { AcceptInvitation } from '@/features/invitations/accept-invitation';

export const metadata: Metadata = { title: 'Invitation', referrer: 'no-referrer' };

/**
 * Invitation acceptance (public; the link in the invitation email is `${APP_URL}/invitations/{token}`,
 * AUTHORIZATION §1.4). The token is only sent to the API (preview / accept / decline), never stored.
 */
export default async function InvitationPage({ params }: PageProps<'/invitations/[token]'>) {
  const { token } = await params;
  return <AcceptInvitation token={token} />;
}
