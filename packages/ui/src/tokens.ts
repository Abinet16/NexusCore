/**
 * NexusCore design tokens — single source for the Ant Design theme (./theme.ts) and the Tailwind
 * theme variables (./theme.css must mirror these values; a unit test enforces it).
 */
export const tokens = {
  color: {
    brand: '#4f46e5',
    brandHover: '#4338ca',
    success: '#16a34a',
    warning: '#d97706',
    error: '#dc2626',
    info: '#2563eb',
    surface: '#ffffff',
    surfaceMuted: '#f5f6fa',
    border: '#e5e7eb',
    text: '#111827',
    textMuted: '#6b7280',
  },
  radius: { sm: 4, md: 8, lg: 12 },
  font: {
    sans: 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
    mono: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  },
  layout: { headerHeight: 56, siderWidth: 240 },
} as const;

export type Tokens = typeof tokens;
