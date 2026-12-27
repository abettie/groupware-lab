import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { NoSkipReporter } from './test/support/no-skip-reporter.ts';

// DB と Floci の S3 を使うテスト(npm run test:s3)。CI では動かさない
export default defineConfig({
  test: {
    root: fileURLToPath(new URL('.', import.meta.url)),
    include: ['test/s3/**/*.s3.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    reporters: ['default', new NoSkipReporter()],
    passWithNoTests: false,
    allowOnly: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
