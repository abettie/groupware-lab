import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const cwd = fileURLToPath(new URL('../..', import.meta.url));

// 仮の path は型情報を作れないため、型を使う規則を外して構文の規則を確かめる
const syntaxOnly = new ESLint({ cwd, overrideConfig: tseslint.configs.disableTypeChecked });

async function ruleIds(eslint: ESLint, code: string, filePath: string): Promise<string[]> {
  const results = await eslint.lintText(code, { filePath });
  const messages = results.flatMap((result) => result.messages);
  const fatal = messages.find((message) => message.fatal);
  if (fatal) throw new Error(fatal.message);
  return [...new Set(messages.map((message) => message.ruleId ?? ''))];
}

const server = 'apps/server/src/features/schedule/service.ts';
const config = 'apps/server/src/platform/config/index.ts';
const http = 'apps/server/src/platform/http/app.ts';
const entry = 'apps/server/src/entry/api.ts';
const certificate = 'apps/server/src/platform/http/certificate.ts';
const contract = 'packages/contract/src/schedule.ts';
const datetime = 'packages/contract/src/common/datetime.ts';
const datetimeDir = 'packages/contract/src/common/datetime/format.ts';
const web = 'apps/web/src/features/schedule/page.tsx';
const serverTest = 'apps/server/src/features/schedule/service.test.ts';
const dbTest = 'apps/server/test/schedule.test.ts';
const toolConfig = 'apps/server/drizzle.config.ts';
const script = 'scripts/seed.mjs';

type Case = [rule: string, filePath: string, code: string];

const violations: Case[] = [
  ['local/no-env-access', server, 'export const a = process.env.HOST;'],
  ['local/no-env-access', server, "export const a = process['env'];"],
  ['local/no-env-access', server, 'export const a = globalThis.process.env;'],
  ['local/no-env-access', server, 'const { env } = process; export const a = env;'],
  ['local/no-env-access', server, "import { env } from 'node:process'; export const a = env;"],
  ['local/no-env-access', server, "import p from 'node:process'; export const a = p.env;"],
  ['local/no-env-access', server, "import * as p from 'process'; export const a = p.env;"],
  ['local/no-env-access', server, "export { env } from 'node:process';"],
  ['local/no-env-access', server, "export const a = import('node:process');"],
  ['local/no-env-access', http, 'export const a = process.env.HOST;'],
  ['local/no-env-access', web, 'export const a = process.env.HOST;'],
  [
    'local/no-env-access',
    'apps/server/src/features/schedule/schedule.config.ts',
    'export const a = process.env.HOST;',
  ],
  [
    'local/no-env-access',
    'apps/web/src/features/schedule/schedule.config.ts',
    'export const a = process.env.HOST;',
  ],
  ['local/no-import-meta-env', web, 'export const a = import.meta.env.MODE;'],
  ['local/no-import-meta-env', web, 'const { env } = import.meta; export const a = env;'],
  ['local/no-ambient-now', server, 'export const a = new Date();'],
  ['local/no-ambient-now', server, 'export const a = Date();'],
  ['local/no-ambient-now', server, 'export const a = Date.now();'],
  ['local/no-ambient-now', config, 'export const a = Date.now;'],
  ['local/no-ambient-now', contract, 'export const a = new globalThis.Date();'],
  ['local/no-ambient-now', datetime, 'export const a = new Date();'],
  ['local/no-local-time', server, 'export const a = (d: Date) => d.getHours();'],
  ['local/no-local-time', server, 'export const a = (d: Date) => d.setDate(1);'],
  ['local/no-local-time', web, 'export const a = (d: Date) => d.getDay();'],
  ['local/no-local-time', web, 'export const a = (d: Date) => d.toLocaleDateString();'],
  ['local/no-local-time', web, 'export const a = new Date(0).toLocaleString();'],
  ['local/no-local-time', contract, 'export const a = (d: Date) => d.getTimezoneOffset();'],
  ['local/no-local-time', contract, 'export const a = new Date(2026, 0);'],
  ['local/no-local-time', contract, 'export const a = (x: [number, number]) => new Date(...x);'],
  ['local/no-raw-html', web, 'export const a = <div dangerouslySetInnerHTML={{ __html: "" }} />;'],
  ['local/no-raw-html', web, 'export const a = { dangerouslySetInnerHTML: { __html: "" } };'],
  ['local/no-raw-html', web, 'export const a = (e: Element) => { e.innerHTML = ""; };'],
  ['local/no-raw-html', web, 'export const a = (e: Element) => { e.outerHTML += ""; };'],
  [
    'local/no-raw-html',
    web,
    'export const a = (e: Element) => { e.insertAdjacentHTML("beforeend", ""); };',
  ],
  ['local/no-raw-html', web, 'document.write("");'],
  ['local/no-raw-html', web, 'export const a = <iframe srcDoc="" />;'],
  ['local/no-raw-html', web, 'export const a = { srcDoc: "" };'],
  ['local/no-raw-html', web, 'export const a = (e: HTMLIFrameElement) => { e.srcdoc = ""; };'],
  ['local/no-raw-html', web, 'export const a = (r: Range) => r.createContextualFragment("");'],
  ['local/no-raw-html', web, 'export const a = (e: Element) => { e.setHTMLUnsafe(""); };'],
  ['local/no-unsafe-server-api', server, 'export const a = Math.random();'],
  ['local/no-unsafe-server-api', http, 'export const a = globalThis.Math["random"];'],
  ['local/no-unsafe-server-api', server, 'const { random } = Math; export const a = random;'],
  ['local/no-unsafe-server-api', server, "export { exec } from 'node:child_process';"],
  ['local/no-unsafe-server-api', server, "export * from 'child_process';"],
  ['local/no-unsafe-server-api', server, "export const a = import('node:child_process');"],
  ['local/no-unsafe-server-api', certificate, 'export const a = Math.random();'],
  ['local/no-unsafe-server-api', http, "export { execFile } from 'node:child_process';"],
  ['no-eval', server, 'eval("1");'],
  ['no-new-func', server, 'export const a = new Function("return 1");'],
  ['local/restrict-hono-imports', server, "import { Hono } from 'hono'; export const a = Hono;"],
  ['local/restrict-hono-imports', server, "export { serve } from '@hono/node-server';"],
  ['local/restrict-hono-imports', server, "export const a = import('hono/factory');"],
  ['local/restrict-hono-imports', server, "export type A = import('hono').Hono;"],
  ['local/restrict-hono-imports', contract, "export * from 'hono';"],
  ['local/restrict-hono-imports', entry, "import { Hono } from 'hono'; export const a = Hono;"],
  ['local/restrict-hono-imports', web, "import { Hono } from 'hono'; export const a = Hono;"],
  [
    '@typescript-eslint/no-import-type-side-effects',
    web,
    "import { type A } from './a.ts'; export type B = A;",
  ],
  [
    'react-hooks/rules-of-hooks',
    web,
    "import { useState } from 'react'; export function A(x: boolean) { if (x) useState(0); return null; }",
  ],
];

const page = 'apps/web/src/app/home.tsx';
for (const filePath of [web, page, 'apps/web/src/app.tsx', 'apps/web/src/main.tsx']) {
  for (const code of [
    "export { Modal } from '@mantine/core';",
    "import { Drawer } from '@mantine/core'; export const a = Drawer;",
    "export { MantineProvider } from '@mantine/core';",
    "import * as core from '@mantine/core'; export const a = core;",
    "export { DatePickerInput } from '@mantine/dates';",
    "export { useForm } from '@mantine/form';",
    "export { notifications } from '@mantine/notifications';",
    "export { default } from 'dayjs';",
    "import 'dayjs/locale/ja';",
    "export { ModalRoot } from '@mantine/core';",
    "export { ModalBase } from '@mantine/core';",
    "export { DrawerRoot } from '@mantine/core';",
    "export { InlineStyles } from '@mantine/core';",
  ]) {
    violations.push(['no-restricted-imports', filePath, code]);
  }
}

for (const code of [
  "export const a = import('@mantine/dates');",
  "export const a = import('@mantine/core');",
  "export const a = import('@mantine/form');",
  "export const a = import('@mantine/notifications');",
  "export const a = import('dayjs/locale/ja');",
]) {
  violations.push(['no-restricted-syntax', web, code]);
}
violations.push(['local/no-raw-html', web, 'export const a = <style>{""}</style>;']);
violations.push([
  'local/no-raw-html',
  'apps/web/src/shared/ui/page.tsx',
  'export const a = <style />;',
]);

const allowed: [name: string, filePath: string, code: string][] = [
  ['画面の分割の import', web, "export const a = import('./b.tsx');"],
  ['機能の Mantine の部品', web, "export { Button } from '@mantine/core';"],
  [
    'shared の Modal',
    'apps/web/src/shared/ui/dialog.tsx',
    "export { Modal } from '@mantine/core';",
  ],
  ['設定の file の環境変数', config, 'export const a = process.env;'],
  ['process のほかの項目', server, 'export const a = process.pid;'],
  ['ほかの object の env', server, 'export const a = (x: { env: string }) => x.env;'],
  ['時刻を指定した Date', server, 'export const a = new Date("2026-01-01T00:00:00.000Z");'],
  ['UTC の method', server, 'export const a = (d: Date) => d.getUTCHours();'],
  ['数値の toLocaleString', web, 'export const a = (n: number) => n.toLocaleString("ja-JP");'],
  ['datetime の file', datetime, 'export const a = (d: Date) => d.getHours();'],
  ['datetime の directory', datetimeDir, 'export const a = new Date(2026, 0);'],
  ['画面の現在時刻', web, 'export const a = Date.now();'],
  ['textContent', web, 'export const a = (e: Element) => { e.textContent = ""; };'],
  ['platform/http の hono', http, "import { Hono } from 'hono'; export const a = Hono;"],
  ['entry の node-server', entry, "export { serve } from '@hono/node-server';"],
  ['画面の hono/client', web, "export { hc } from 'hono/client';"],
  ['test の Math.random', serverTest, 'export const a = Math.random();'],
  ['証明書を作る file の child_process', certificate, "export * from 'node:child_process';"],
  ['画面の Math.random', web, 'export const a = Math.random();'],
  ['DB を使うテストの環境変数', dbTest, 'export const a = process.env;'],
  ['道具の設定の環境変数', toolConfig, 'export const a = process.env;'],
  ['script の環境変数と console', script, 'console.log(process.env);'],
];

describe('ESLint の規則', () => {
  it.each(violations)('%s: %s の %s を止める', async (rule, filePath, code) => {
    expect(await ruleIds(syntaxOnly, code, filePath)).toContain(rule);
  });

  it.each(allowed)('%sは通す', async (_name, filePath, code) => {
    expect(await ruleIds(syntaxOnly, code, filePath)).toEqual([]);
  });

  it('待ち忘れた Promise を止める', async () => {
    // 型情報が必要なので、実在する file の path を使う
    const code = 'const run = async () => { await Promise.resolve(); };\nrun();\n';

    expect(await ruleIds(new ESLint({ cwd }), code, entry)).toEqual([
      '@typescript-eslint/no-floating-promises',
    ]);
  });

  it.each([
    '// eslint-disable-next-line local/no-ambient-now\nexport const a = Date.now();\n',
    'export const a = Date.now(); // eslint-disable-line\n',
    '/* eslint-disable */\nexport const a = Date.now();\n',
    '/* eslint local/no-ambient-now: "off" */\nexport const a = Date.now();\n',
  ])('comment で規則を無効にできない: %s', async (code) => {
    expect(await ruleIds(syntaxOnly, code, server)).toContain('local/no-ambient-now');
  });

  it.each(['// @ts-ignore\nexport const a = 1;\n', '// @ts-nocheck\nexport const a = 1;\n'])(
    '型チェックを無効にする comment を止める: %s',
    async (code) => {
      expect(await ruleIds(syntaxOnly, code, server)).toContain(
        '@typescript-eslint/ban-ts-comment',
      );
    },
  );
});
