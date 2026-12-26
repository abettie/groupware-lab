import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { NoSkipReporter } from './test/support/no-skip-reporter.ts';

const common = {
  testTimeout: 30_000,
  hookTimeout: 120_000,
};

// DB を使うテスト。接続先は PG*(npm run local -- exec --ops -- npm run test:db)
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    globalSetup: ['test/support/global-setup.ts'],
    reporters: ['default', new NoSkipReporter()],
    passWithNoTests: false,
    allowOnly: false,
    maxWorkers: 4,
    projects: [
      {
        extends: true,
        test: {
          ...common,
          name: 'db',
          include: ['test/**/*.test.ts'],
          exclude: ['test/**/*.exclusive.test.ts'],
          sequence: { groupOrder: 0 },
        },
      },
      {
        // ほかの file の検査に影響する変更(PUBLIC への GRANT)をするテストは、単独で実行する
        extends: true,
        test: {
          ...common,
          name: 'db-exclusive',
          include: ['test/**/*.exclusive.test.ts'],
          sequence: { groupOrder: 1 },
          fileParallelism: false,
        },
      },
    ],
  },
});
