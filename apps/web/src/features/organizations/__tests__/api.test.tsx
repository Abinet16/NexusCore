/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';

import { ApiError } from '@/lib/api-client';
import { queryKeys } from '@/lib/query-keys';
import { createTestQueryClient, jsonResponse, mockFetch } from '@/test/render';

import { findOrganizationBySlug, useCreateOrganization, useMyOrganizations, useOrganization } from '../api';

const acme = { id: 'o1', name: 'Acme', slug: 'acme', logoUrl: null, status: 'active', membershipId: 'm1', roles: [] };

function wrapperFor(queryClient = createTestQueryClient()) {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe('organization hooks', () => {
  it('loads the caller memberships from /api/v1/me/organizations', async () => {
    const { calls } = mockFetch({ 'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [acme] }) });
    const { wrapper } = wrapperFor();
    const { result } = renderHook(() => useMyOrganizations(), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual([acme]);
    expect(calls[0]).toMatchObject({ method: 'GET', url: '/api/v1/me/organizations' });
    expect(findOrganizationBySlug(result.current.data, 'acme')).toEqual(acme);
    expect(findOrganizationBySlug(result.current.data, 'other')).toBeUndefined();
  });

  it('surfaces 401 as an ApiError without retrying', async () => {
    const { fn } = mockFetch({
      'GET /api/v1/me/organizations': () =>
        jsonResponse(401, { error: { code: 'UNAUTHENTICATED', message: 'no session', requestId: 'r1' } }),
    });
    const { wrapper } = wrapperFor();
    const { result } = renderHook(() => useMyOrganizations(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(ApiError);
    expect(result.current.error).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('fetches an organization by id only when enabled', async () => {
    const { calls } = mockFetch({
      'GET /api/v1/orgs/o1': () => jsonResponse(200, { data: { ...acme, createdAt: 'x', updatedAt: 'x' } }),
    });
    const { wrapper } = wrapperFor();
    const disabled = renderHook(() => useOrganization(undefined), { wrapper });
    expect(disabled.result.current.fetchStatus).toBe('idle');
    const { result } = renderHook(() => useOrganization('o1'), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(calls).toHaveLength(1);
  });

  it('creates an organization, caches it and refreshes the membership list', async () => {
    const created = { ...acme, createdAt: '2026-12-08T00:00:00.000Z', updatedAt: '2026-12-08T00:00:00.000Z' };
    const { calls } = mockFetch({
      'POST /api/v1/orgs': () => jsonResponse(201, { data: created }),
      'GET /api/v1/me/organizations': () => jsonResponse(200, { data: [acme] }),
    });
    const { wrapper, queryClient } = wrapperFor();
    queryClient.setQueryData(queryKeys.me.organizations(), []);
    const { result } = renderHook(() => useCreateOrganization(), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({ name: 'Acme', slug: 'acme' });
    });
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/v1/orgs', body: { name: 'Acme', slug: 'acme' } });
    expect(queryClient.getQueryData(queryKeys.organizations.detail('o1'))).toEqual(created);
    expect(queryClient.getQueryState(queryKeys.me.organizations())?.isInvalidated).toBeDefined();
  });
});
