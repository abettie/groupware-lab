import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repositoryRoot, ['WEB_PORT', 'PORT']);

  // 見本の画面は、通常の build に含めない
  const gallery = mode === 'gallery';
  const port = Number(env['WEB_PORT'] ?? 5173);

  return {
    plugins: [react()],
    // .env の値を画面の code に渡さない
    envDir: false,
    ...(gallery && {
      build: {
        outDir: 'gallery/dist',
        rolldownOptions: { input: fileURLToPath(new URL('gallery/index.html', import.meta.url)) },
      },
    }),
    // 本番と同じ CSP で、違反が出ないことを確かめる
    preview: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      headers: {
        'Content-Security-Policy':
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
      },
    },
    server: {
      host: '127.0.0.1',
      port,
      strictPort: true,
      // 既定では repository 全体が /@fs/ で読めるため、画面に必要な directory に絞る
      fs: {
        allow: ['apps/web', 'packages/contract', 'node_modules'].map(
          (path) => `${repositoryRoot}${path}`,
        ),
      },
      cors: false,
      proxy: { '/api': `http://127.0.0.1:${env['PORT'] ?? '3000'}` },
    },
  };
});
