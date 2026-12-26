import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const repositoryRoot = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, repositoryRoot, ['WEB_PORT', 'PORT']);

  return {
    plugins: [react()],
    // .env の値を画面の code に渡さない
    envDir: false,
    server: {
      host: '127.0.0.1',
      port: Number(env['WEB_PORT'] ?? 5173),
      strictPort: true,
      cors: false,
      proxy: { '/api': `http://127.0.0.1:${env['PORT'] ?? '3000'}` },
    },
  };
});
