/** Jest setup: Testing Library matchers + browser APIs that Ant Design expects but jsdom lacks. */
import '@testing-library/jest-dom';
import { configure } from '@testing-library/react';

// antd renders slowly in jsdom; the default 1 s findBy*/waitFor budget flakes when the whole monorepo tests in parallel
configure({ asyncUtilTimeout: 5_000 });

if (typeof window !== 'undefined') {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }
  if (typeof globalThis.MessageChannel === 'undefined') {
    // used by Ant Design's form/scheduling helpers; a timer-based channel is enough in tests
    class MessageChannelStub {
      port1: { onmessage: ((event: { data: unknown }) => void) | null; close: () => void } = {
        onmessage: null,
        close: () => undefined,
      };
      port2 = {
        postMessage: (data: unknown) => {
          setTimeout(() => this.port1.onmessage?.({ data }), 0);
        },
        close: () => undefined,
      };
    }
    Object.defineProperty(globalThis, 'MessageChannel', { writable: true, value: MessageChannelStub });
  }
  // jsdom does not implement pseudo-element styles (used by Ant Design's scroll locking in drawers/modals)
  const getComputedStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = (element: Element, _pseudo?: string | null) => getComputedStyle(element);
  if (!('ResizeObserver' in window)) {
    class ResizeObserverStub {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    Object.defineProperty(window, 'ResizeObserver', { writable: true, value: ResizeObserverStub });
  }
}
