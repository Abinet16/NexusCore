/** Shared `next/navigation` mock state for component tests (`jest.mock('next/navigation', () => nav.module)`). */
export const router = {
  push: jest.fn(),
  replace: jest.fn(),
  refresh: jest.fn(),
  back: jest.fn(),
  forward: jest.fn(),
  prefetch: jest.fn(),
};

export const navigation = { pathname: '/' };

export const navigationModule = {
  useRouter: () => router,
  usePathname: () => navigation.pathname,
  useSearchParams: () => new URLSearchParams(),
};
