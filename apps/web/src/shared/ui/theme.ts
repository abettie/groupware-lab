import {
  CloseButton,
  createTheme,
  Drawer,
  Modal,
  MultiSelect,
  Notification,
  NumberInput,
  PasswordInput,
  Select,
  type CSSVariablesResolver,
} from '@mantine/core';

const closeLabel = { 'aria-label': '閉じる' };
const clearLabel = { 'aria-label': 'クリア' };

export const theme = createTheme({
  // 白の背景と文字で 4.5:1 以上になる濃さにする
  primaryShade: 8,
  fontFamily:
    '-apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif',
  breakpoints: { sm: '48em' },
  respectReducedMotion: true,
  components: {
    // Mantine の持つ読み上げの文は英語か空のため、日本語にする
    CloseButton: CloseButton.extend({ defaultProps: closeLabel }),
    Modal: Modal.extend({ defaultProps: { closeButtonProps: closeLabel } }),
    Drawer: Drawer.extend({ defaultProps: { closeButtonProps: closeLabel } }),
    Notification: Notification.extend({ defaultProps: { closeButtonProps: closeLabel } }),
    // クリアと矢印を並べると、44px の button が文字に重なるため、入れ替える
    Select: Select.extend({
      defaultProps: { clearButtonProps: clearLabel, clearSectionMode: 'clear' },
    }),
    MultiSelect: MultiSelect.extend({
      defaultProps: { clearButtonProps: clearLabel, clearSectionMode: 'clear' },
    }),
    // 上下の小さい button は押しにくい。上下の key は使える
    NumberInput: NumberInput.extend({ defaultProps: { hideControls: true } }),
    PasswordInput: PasswordInput.extend({
      defaultProps: {
        visibilityToggleButtonProps: { 'aria-label': 'パスワードの表示を切り替える' },
      },
    }),
  },
});

export const cssVariablesResolver: CSSVariablesResolver = (mantine) => ({
  variables: {},
  light: {
    '--mantine-color-dimmed': mantine.colors.gray[7],
    '--mantine-color-error': mantine.colors.red[9],
    '--mantine-color-placeholder': mantine.colors.gray[7],
  },
  dark: {},
});
