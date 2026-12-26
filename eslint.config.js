import { defineConfig, globalIgnores } from 'eslint/config';
import base from './tools/lint/eslint/base.js';
import contract from './tools/lint/eslint/contract.js';
import server from './tools/lint/eslint/server.js';
import web from './tools/lint/eslint/web.js';

export default defineConfig(
  globalIgnores(['**/dist/', '**/coverage/', 'tools/lint/fixtures/', '.claude/', 'infra/']),
  base,
  contract,
  server,
  web,
);
