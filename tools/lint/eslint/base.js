import { fileURLToPath } from 'node:url';
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';
import local from './rules/index.js';

export default defineConfig(
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: fileURLToPath(new URL('../../..', import.meta.url)),
      },
    },
    // comment で規則を無効にできないようにする。例外が必要な場合は、
    // tools/lint/eslint/ の設定に path 単位で、理由とともに書く
    linterOptions: { noInlineConfig: true },
    plugins: { local },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      // import { type X } は実行時の import が残り、画面に server の code が入りうる
      '@typescript-eslint/no-import-type-side-effects': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      'local/no-local-time': 'error',
      'local/no-raw-html': 'error',
      'local/restrict-hono-imports': 'error',
    },
  },
  {
    files: ['apps/**', 'packages/**'],
    // 道具の設定と DB を使うテストは、アプリの code ではないので環境変数を直接読める
    ignores: ['apps/server/test/**', 'apps/*/*.config.ts'],
    rules: { 'local/no-env-access': 'error' },
  },
  {
    // log は掃除をする logger から出す。console は、error の message に入った値をそのまま出す
    files: ['apps/**', 'packages/**'],
    // テストは、画面の console の出力の確認などに使う
    ignores: ['**/*.test.{ts,tsx}', 'apps/server/test/**', 'apps/web/src/shared/test/**'],
    rules: {
      'no-console': 'error',
      'no-restricted-globals': ['error', 'console'],
      'local/no-console-access': 'error',
    },
  },
  {
    // ブラウザーで reportError がないときの、最後の出力先
    files: ['apps/web/src/shared/ui/report-error.ts'],
    rules: { 'no-console': 'off', 'no-restricted-globals': 'off' },
  },
  // JS の file も型チェック(checkJs)の対象で、未定義の名前はそちらで分かる
  { files: ['**/*.{js,mjs}'], rules: { 'no-undef': 'off' } },
);
