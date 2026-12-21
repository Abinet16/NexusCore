import type { PlatformRole } from '@nexuscore/contracts';
import type { ReactElement } from 'react';

import { renderWithProviders } from '@/test/render';

import { accessForRole, PlatformAccessContext } from '../access';

export const ORG_ID = '11111111-1111-4111-8111-111111111111';
export const USER_ID = '33333333-3333-4333-8333-333333333333';

/** Renders an admin page as the given platform role (the gate itself is covered by access.test). */
export function renderAsPlatform(
  ui: ReactElement,
  role: Exclude<PlatformRole, 'user'> = 'platform_admin',
): ReturnType<typeof renderWithProviders> {
  return renderWithProviders(
    <PlatformAccessContext.Provider value={accessForRole(role)}>{ui}</PlatformAccessContext.Provider>,
  );
}

export { jsonResponse, mockFetch } from '@/test/render';
export { apiError, pageOf } from '@/test/workspace';

import { screen } from '@testing-library/react';

/** The dialog (Modal / confirm) that contains the given title text: nearest ancestor holding buttons. */
export async function dialogTitled(title: string): Promise<HTMLElement> {
  for (const heading of await screen.findAllByText(title)) {
    let node: HTMLElement | null = heading;
    while (node && !node.querySelector('button')) node = node.parentElement;
    if (node) return node;
  }
  throw new Error(`no dialog around "${title}"`);
}
