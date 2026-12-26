import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';

export default defineConfig({
  files: ['apps/web/**/*.{ts,tsx}'],
  extends: [reactHooks.configs.flat.recommended],
  rules: {
    'local/no-import-meta-env': 'error',
    'local/restrict-hono-imports': ['error', { allow: ['hono/client'] }],
  },
});
