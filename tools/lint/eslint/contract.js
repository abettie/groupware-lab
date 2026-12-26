import { defineConfig } from 'eslint/config';

export default defineConfig(
  {
    files: ['packages/contract/**'],
    rules: { 'local/no-ambient-now': 'error' },
  },
  {
    // 日本時間への変換を実装する場所だけは、Date の method を使える
    files: [
      'packages/contract/src/common/datetime{,.test}.ts',
      'packages/contract/src/common/datetime/**',
    ],
    rules: { 'local/no-local-time': 'off' },
  },
);
