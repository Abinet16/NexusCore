'use client';

import { antdTheme } from '@nexuscore/ui';
import { QueryClientProvider } from '@tanstack/react-query';
import { App as AntdApp, ConfigProvider } from 'antd';
import { type ReactNode, useState } from 'react';

import { createQueryClient } from '@/lib/query-client';

/** Client-side providers: TanStack Query cache + Ant Design theme / message & modal context. */
export function Providers({ children }: { children: ReactNode }) {
  // one QueryClient per browser session (not per render), never shared between server requests
  const [queryClient] = useState(createQueryClient);
  return (
    <QueryClientProvider client={queryClient}>
      <ConfigProvider theme={antdTheme}>
        <AntdApp>{children}</AntdApp>
      </ConfigProvider>
    </QueryClientProvider>
  );
}
