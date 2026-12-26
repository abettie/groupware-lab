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
    // 外部との通信は platform の共通部品(SDK を使う mail、secrets など)に限る
    files: ['apps/server/src/**'],
    ignores: ['**/*.test.ts'],
    rules: { 'local/no-direct-network': 'error' },
  },
  {
    // API の受信の server を作る
    files: ['apps/server/src/platform/http/server.ts'],
    rules: { 'local/no-direct-network': ['error', { allow: ['node:http', 'node:https'] }] },
  },
  {
    // log は掃除をする logger から出す
    files: ['apps/server/src/**'],
    // ops は、command がないときの使い方を表示する
    ignores: ['apps/server/src/entry/ops.ts'],
    rules: { 'local/no-std-streams': 'error' },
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
  {
    // 現在時刻を取得してよいのは、ctx.now の元になる clock だけ
    files: ['apps/server/src/platform/clock/index.ts'],
    rules: { 'local/no-ambient-now': 'off' },
  },
  {
    // DB を使うテスト(apps/server/test/)は、守りの確認のために生の SQL などを使うので対象外
    files: ['apps/server/src/**'],
    rules: {
      'local/no-unsafe-sql': 'error',
      'local/no-raw-table': 'error',
      'local/no-forged-context': 'error',
      'local/define-route-in-routes': 'error',
    },
  },
  {
    // 列の既定値に now() を使う
    files: ['apps/server/src/platform/db/columns.ts'],
    rules: { 'local/no-unsafe-sql': ['error', { allowNow: true }] },
  },
  {
    files: ['apps/server/src/platform/db/**'],
    rules: { 'local/no-raw-table': 'off' },
  },
  {
    files: ['apps/server/src/platform/{db,tenant}/**'],
    rules: { 'local/no-forged-context': 'off' },
  },
  {
    files: [
      'apps/server/src/**/routes.ts',
      'apps/server/src/**/routes/**',
      'apps/server/src/platform/**',
      'apps/server/src/**/*.test.ts',
    ],
    rules: { 'local/define-route-in-routes': 'off' },
  },
  {
    files: ['apps/server/src/{features,control}/**'],
    ignores: ['**/*.test.ts'],
    rules: { 'local/no-module-state': 'error' },
  },
  {
    files: ['apps/server/src/platform/http/**'],
    ignores: ['apps/server/src/platform/http/serve-routes.ts'],
    rules: { 'local/no-direct-route': 'error' },
  },
  {
    files: ['apps/server/src/{features,platform}/*/{schema.ts,schema/**}'],
    rules: { 'local/no-schema-reexport': 'error' },
  },
);
