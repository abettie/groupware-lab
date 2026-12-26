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
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { local },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      // import { type X } は実行時の import が残り、画面に server の code が入りうる
      '@typescript-eslint/no-import-type-side-effects': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      'local/no-env-access': 'error',
      'local/no-local-time': 'error',
      'local/no-raw-html': 'error',
      'local/restrict-hono-imports': 'error',
    },
    // JS の file も型チェック(checkJs)の対象で、未定義の名前はそちらで分かる
  },
  { files: ['**/*.js'], rules: { 'no-undef': 'off' } },
);
