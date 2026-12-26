import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { NoSkipReporter } from './test/support/no-skip-reporter.ts';

// DB を使うテスト。接続先は PG*(npm run local -- exec --ops -- npm run test:db)
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    reporters: ['default', new NoSkipReporter()],
    passWithNoTests: false,
    allowOnly: false,
    maxWorkers: 4,
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
