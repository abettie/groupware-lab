import { PasswordInput, TextInput } from '@mantine/core';
import type { AppFormHandle } from '../ui/index.ts';

export const plainInput = { autoCapitalize: 'none', spellCheck: false } as const;

type InputProps = ReturnType<AppFormHandle<object, object>['field']>;

/** テナントとシステム管理者のログインで、共通の欄 */
export function LoginFields({ loginId, password }: { loginId: InputProps; password: InputProps }) {
  return (
    <>
      <TextInput
        label="ログイン ID"
        withAsterisk
        autoComplete="username"
        {...plainInput}
        {...loginId}
      />
      <PasswordInput
        label="パスワード"
        withAsterisk
        autoComplete="current-password"
        visibilityToggleFocusable
        {...plainInput}
        {...password}
      />
    </>
  );
}
