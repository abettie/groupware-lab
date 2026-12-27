import { PasswordInput, type PasswordInputProps } from '@mantine/core';

/** 貼り付けと password manager を妨げない。表示は切り替えられる */
export function PasswordField(props: PasswordInputProps) {
  return (
    <PasswordInput
      withAsterisk
      visibilityToggleFocusable
      autoCapitalize="none"
      spellCheck={false}
      {...props}
    />
  );
}

export const newPasswordProps = {
  label: '新しいパスワード',
  description: '15〜128 文字',
  autoComplete: 'new-password',
} as const;
