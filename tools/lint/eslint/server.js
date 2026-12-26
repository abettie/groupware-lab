import { defineConfig } from 'eslint/config';

export default defineConfig(
  {
    files: ['apps/server/**'],
    rules: { 'local/no-ambient-now': 'error' },
  },
  {
    files: ['apps/server/src/**'],
    ignores: ['**/*.test.ts'],
    rules: { 'local/no-unsafe-server-api': 'error' },
  },
  {
    // 環境変数を読んでよいのは設定の file だけ
    files: ['apps/server/src/platform/config/**'],
    rules: { 'local/no-env-access': 'off' },
  },
  {
    files: ['apps/server/src/platform/http/**'],
    rules: { 'local/restrict-hono-imports': 'off' },
  },
  {
    // 自己署名証明書は openssl の command で作る。引数は固定で、外からの値を渡さない
    files: ['apps/server/src/platform/http/certificate.ts'],
    rules: { 'local/no-unsafe-server-api': ['error', { allowChildProcess: true }] },
  },
  {
    files: ['apps/server/src/entry/**'],
    rules: { 'local/restrict-hono-imports': ['error', { allow: ['@hono/node-server'] }] },
  },
);
