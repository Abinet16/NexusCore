/** @jest-environment jsdom */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';

import { queryKeys } from '@/lib/query-keys';
import { createTestQueryClient, jsonResponse, mockFetch } from '@/test/render';
import { ORG_ID } from '@/test/workspace';

import {
  useActivateModule,
  useConfigureModule,
  useDeactivateModule,
  useInstalledModules,
  useInstallModule,
  useModuleCatalog,
  useModuleConfiguration,
  useUninstallModule,
} from '../api';
import { catalogModule, installation } from './fixtures';

const BASE = `/api/v1/orgs/${ORG_ID}/modules`;

function setup() {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe('module hooks', () => {
  it('loads the catalog and the installed list', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/catalog`]: () => jsonResponse(200, { data: [catalogModule()] }),
      [`GET ${BASE}`]: () => jsonResponse(200, { data: [installation()] }),
    });
    const { wrapper } = setup();
    const catalog = renderHook(() => useModuleCatalog(ORG_ID), { wrapper });
    const installed = renderHook(() => useInstalledModules(ORG_ID), { wrapper });
    await waitFor(() => expect(catalog.result.current.isSuccess && installed.result.current.isSuccess).toBe(true));
    expect(catalog.result.current.data?.[0]?.key).toBe('crm');
    expect(installed.result.current.data?.[0]?.status).toBe('active');
    expect(calls.map((c) => c.url)).toEqual(expect.arrayContaining([`${BASE}/catalog`, BASE]));
  });

  it('loads configuration only when enabled', async () => {
    const { calls } = mockFetch({
      [`GET ${BASE}/crm/configuration`]: () => jsonResponse(200, { data: { values: { a: 1 }, schema: null } }),
    });
    const { wrapper } = setup();
    const off = renderHook(() => useModuleConfiguration(ORG_ID, 'crm', false), { wrapper });
    expect(off.result.current.fetchStatus).toBe('idle');
    const on = renderHook(() => useModuleConfiguration(ORG_ID, 'crm'), { wrapper });
    await waitFor(() => expect(on.result.current.isSuccess).toBe(true));
    expect(on.result.current.data).toEqual({ values: { a: 1 }, schema: null });
    expect(calls).toHaveLength(1);
  });

  it('sends lifecycle commands to the right endpoints and refreshes the org cache', async () => {
    const { calls } = mockFetch({
      [`POST ${BASE}/crm/install`]: () => jsonResponse(201, { data: installation({ status: 'installing' }) }),
      [`POST ${BASE}/crm/activate`]: () => jsonResponse(200, { data: installation() }),
      [`POST ${BASE}/crm/deactivate`]: () => jsonResponse(200, { data: installation({ status: 'inactive' }) }),
      [`DELETE ${BASE}/crm`]: () => jsonResponse(202, { data: installation({ status: 'uninstalling' }) }),
      [`PUT ${BASE}/crm/configuration`]: () => jsonResponse(200, { data: { values: { a: 2 } } }),
    });
    const { wrapper, queryClient } = setup();
    queryClient.setQueryData(queryKeys.tenant.moduleCatalog(ORG_ID), []);
    const install = renderHook(() => useInstallModule(ORG_ID), { wrapper });
    const activate = renderHook(() => useActivateModule(ORG_ID), { wrapper });
    const deactivate = renderHook(() => useDeactivateModule(ORG_ID), { wrapper });
    const uninstall = renderHook(() => useUninstallModule(ORG_ID), { wrapper });
    const configure = renderHook(() => useConfigureModule(ORG_ID), { wrapper });

    await act(async () => void (await install.result.current.mutateAsync({ key: 'crm', version: '1.0.0' })));
    await act(async () => void (await activate.result.current.mutateAsync('crm')));
    await act(async () => void (await deactivate.result.current.mutateAsync('crm')));
    await act(async () => void (await uninstall.result.current.mutateAsync('crm')));
    await act(async () => void (await configure.result.current.mutateAsync({ key: 'crm', values: { a: 2 } })));

    const mutations = calls.filter((c) => c.method !== 'GET');
    expect(mutations.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${BASE}/crm/install`,
      `POST ${BASE}/crm/activate`,
      `POST ${BASE}/crm/deactivate`,
      `DELETE ${BASE}/crm`,
      `PUT ${BASE}/crm/configuration`,
    ]);
    expect(mutations[0]!.body).toEqual({ version: '1.0.0' });
    expect(mutations[3]!.body).toEqual({ confirm: true });
    expect(mutations[4]!.body).toEqual({ values: { a: 2 } });
    expect(queryClient.getQueryState(queryKeys.tenant.moduleCatalog(ORG_ID))?.isInvalidated).toBe(true);
  });
});
