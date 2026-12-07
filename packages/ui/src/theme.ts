import type { ThemeConfig } from 'antd';

import { tokens } from './tokens';

/** Ant Design theme for the whole app (ConfigProvider `theme`). */
export const antdTheme: ThemeConfig = {
  cssVar: { prefix: 'nx' },
  hashed: false,
  token: {
    colorPrimary: tokens.color.brand,
    colorSuccess: tokens.color.success,
    colorWarning: tokens.color.warning,
    colorError: tokens.color.error,
    colorInfo: tokens.color.info,
    colorBgLayout: tokens.color.surfaceMuted,
    colorBorder: tokens.color.border,
    colorText: tokens.color.text,
    colorTextSecondary: tokens.color.textMuted,
    borderRadius: tokens.radius.md,
    borderRadiusSM: tokens.radius.sm,
    borderRadiusLG: tokens.radius.lg,
    fontFamily: tokens.font.sans,
    fontFamilyCode: tokens.font.mono,
  },
  components: {
    Layout: {
      headerHeight: tokens.layout.headerHeight,
      headerBg: tokens.color.surface,
      siderBg: tokens.color.surface,
      bodyBg: tokens.color.surfaceMuted,
    },
  },
};
