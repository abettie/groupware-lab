import { defineConfig } from 'vitest/config';

// apps/server/test/(DB を使うテスト)は、単体テストに含めない
export default defineConfig({
  test: {
    projects: [
      { test: { name: 'server', include: ['apps/server/src/**/*.test.ts'] } },
      {
        test: { name: 'web', include: ['apps/web/src/**/*.test.{ts,tsx}'], environment: 'jsdom' },
      },
      { test: { name: 'contract', include: ['packages/contract/src/**/*.test.ts'] } },
      {
        test: {
          name: 'tools',
          include: ['tools/**/*.test.ts'],
          exclude: ['tools/lint/fixtures/**'],
          testTimeout: 30_000,
        },
      },
    ],
  },
});
