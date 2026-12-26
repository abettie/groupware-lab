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
  ['no-console', server, 'console.log(1);'],
  ['no-console', entry, 'console.error(1);'],
  ['no-console', web, 'console.info(1);'],
  ['no-console', contract, 'console.warn(1);'],
  ['no-restricted-globals', server, 'export const a = console;'],
  ['local/no-console-access', server, 'globalThis.console.log(1);'],
  ['local/no-console-access', web, "window['console'].log(1);"],
  ['local/no-console-access', server, 'const { console: c } = globalThis; export const a = c;'],
  ['local/no-console-access', server, "import { log } from 'node:console'; export const a = log;"],
  ['local/no-console-access', entry, "import c from 'console'; export const a = c;"],
  ['local/no-console-access', server, "export const a = import('node:console');"],
  ['local/no-console-access', server, "export { log } from 'node:console';"],
  ['local/no-std-streams', server, "process.stdout.write('a');"],
  ['local/no-std-streams', entry, "process['stderr'].write('a');"],
  ['local/no-std-streams', http, 'export const a = globalThis.process.stdout;'],
  ['local/no-std-streams', server, 'const { stderr } = process; export const a = stderr;'],
  [
    'local/no-std-streams',
    server,
    "import { stdout } from 'node:process'; export const a = stdout;",
  ],
  ['local/no-std-streams', server, "import p from 'node:process'; p.stdout.write('a');"],
  ['local/no-std-streams', server, "export { stderr } from 'node:process';"],
];

const httpServer = 'apps/server/src/platform/http/server.ts';
for (const code of [
  "export const a = () => fetch('https://example.com');",
  'export const a = fetch;',
  "export const a = globalThis.fetch('https://example.com');",
  "export const a = global['fetch'];",
  'const { fetch: f } = globalThis; export const a = f;',
  "export const a = new WebSocket('wss://example.com');",
  "export const a = new EventSource('https://example.com');",
  'export const a = new XMLHttpRequest();',
  "import http from 'node:http'; export const a = http;",
  "import { request } from 'https'; export const a = request;",
  "import * as net from 'node:net'; export const a = net;",
  "import { isIP, connect } from 'node:net'; export const a = [isIP, connect];",
  "import 'node:tls';",
  "export { connect } from 'node:http2';",
  "export * from 'node:dgram';",
  "export const a = import('undici');",
  'export const a = import(`node:http`);',
  "import u = require('node:net'); export const a = u;",
  "declare const require: (name: string) => unknown; export const a = require('http');",
  "export const a = process.getBuiltinModule('node:https');",
]) {
  violations.push(['local/no-direct-network', server, code]);
}
violations.push(
  ['local/no-direct-network', config, "export const a = fetch('https://example.com');"],
  ['local/no-direct-network', httpServer, "import n from 'node:net'; export const a = n;"],
);

const columns = 'apps/server/src/platform/db/columns.ts';
const dbFile = 'apps/server/src/platform/db/tables.ts';
const tenantFile = 'apps/server/src/platform/tenant/connections.ts';
const clockFile = 'apps/server/src/platform/clock/index.ts';
const routes = 'apps/server/src/features/schedule/routes.ts';
const serveRoutes = 'apps/server/src/platform/http/serve-routes.ts';
const importSql = "import { sql } from 'drizzle-orm'; ";

for (const code of [
  'export const a = sql.raw("x");',
  'export const a = sql["raw"]("x");',
  'const { raw } = sql; export const a = raw;',
  'const q = sql; export const a = q.raw("x");',
  'export const a = sql`select now()`;',
  'export const a = sql<Date>`CURRENT_TIMESTAMP`;',
  'export const a = sql`select clock_timestamp ()`;',
  'export const a = sql`select statement_timestamp(), transaction_timestamp()`;',
  'export const a = sql`localtimestamp`;',
  'export const a = sql`localtime`;',
  'export const a = sql`current_date`;',
  'export const a = sql`current_time`;',
  'export const a = sql`timeofday()`;',
  "export const a = sql`'now'::timestamptz`;",
  'export const a = sql`begin`;',
  'export const a = sql`COMMIT`;',
  'export const a = sql` rollback`;',
  'export const a = sql`set role x`;',
  'export const a = sql`select 1; set role x`;',
]) {
  violations.push(['local/no-unsafe-sql', server, importSql + code]);
}
violations.push(
  [
    'local/no-unsafe-sql',
    server,
    "import { sql as q } from 'drizzle-orm'; export const a = q.raw('x');",
  ],
  [
    'local/no-unsafe-sql',
    server,
    "import * as d from 'drizzle-orm'; export const a = d.sql.raw('x');",
  ],
  [
    'local/no-unsafe-sql',
    server,
    'export const a = (c: { defaultNow(): void }) => c.defaultNow();',
  ],
  ['local/no-unsafe-sql', columns, 'export const a = (c: { $onUpdate(): void }) => c.$onUpdate();'],
  ['local/no-unsafe-sql', columns, `${importSql}export const a = sql.raw('x');`],
  ['local/no-ambient-now', server, 'export const a = () => new Date();'],
  ['local/no-direct-route', http, 'declare const app: any; app.get("/api/a", () => 1);'],
  ['local/no-direct-route', http, 'declare const app: any; app.on("GET", ["/api/a"], 1);'],
  ['local/no-direct-route', http, 'declare const app: any; app.route(`/api`, app);'],
  [
    'local/define-route-in-routes',
    server,
    "import { defineRoute } from '../../platform/http/index.ts'; export const a = defineRoute;",
  ],
  [
    'local/define-route-in-routes',
    entry,
    "import * as http from '../platform/http/index.ts'; export const a = http.defineRoute;",
  ],
);

for (const code of [
  "export { pgTable } from 'drizzle-orm/pg-core';",
  "import { pgSchema as s } from 'drizzle-orm/pg-core'; export const a = s;",
  "export { pgEnum, pgTableCreator } from 'drizzle-orm/pg-core';",
  "export { timestamp } from 'drizzle-orm/pg-core';",
  "export { serial, bigserial, smallserial } from 'drizzle-orm/pg-core';",
  "import * as core from 'drizzle-orm/pg-core'; export const a = core;",
  "export * from 'drizzle-orm/pg-core';",
  "export const a = import('drizzle-orm/pg-core');",
]) {
  violations.push(['local/no-raw-table', server, code]);
}

for (const type of [
  'TenantContext',
  'UserContext',
  'ControlContext',
  'SystemContext',
  'TenantDb',
  'TenantTx',
  'ControlDb',
  'ControlTx',
]) {
  violations.push([
    'local/no-forged-context',
    serverTest,
    `declare const x: unknown; export const a = x as ${type};`,
  ]);
}
violations.push(
  ['local/no-forged-context', server, 'declare const x: unknown; export const a = <UserContext>x;'],
  [
    'local/no-forged-context',
    http,
    "import type { UserContext as U } from '../tenant/index.ts'; declare const x: unknown; export const a = x as Readonly<U>;",
  ],
);

for (const code of [
  'export const a = (tx: { execute(q: string): void }, id: string) => tx.execute(`SELECT ${id}`);',
  'export const a = (tx: { execute(q: string): void }) => tx.execute("COMMIT");',
  'export const a = (tx: { execute(q: string): void }, id: string) => tx.execute("x" + id);',
  "import { SQL } from 'drizzle-orm'; export const a = new SQL([]);",
  "import { StringChunk as C } from 'drizzle-orm'; export const a = (s: string) => new C(s);",
  "import * as d from 'drizzle-orm'; export const a = new d.StringChunk('x');",
  `${importSql}export const a = (s: string) => sql.identifier(s);`,
  `${importSql}export const a = sql\`select set_config(\${1}, \${2}, false)\`;`,
  `${importSql}export const a = sql\`select set_config('a', lower('B'), \${true})\`;`,
  `${importSql}export const a = sql\`select pg_advisory_lock(1)\`;`,
  `${importSql}export const a = sql\`select pg_try_advisory_lock(1)\`;`,
  `${importSql}export const a = sql\`select pg_advisory_lock_shared(1)\`;`,
]) {
  violations.push(['local/no-unsafe-sql', server, code]);
}

for (const code of [
  'let cache: unknown; export const a = () => cache;',
  'export var cache = 1;',
  'export const cache = new Map();',
  'export const cache = new Set<string>();',
  'export const cache = new WeakMap<object, string>();',
  'export const cache: string[] = [];',
  'export const cache = {};',
  'export const cache = [] as string[];',
  'export const state = { byId: new Map() };',
]) {
  violations.push(['local/no-module-state', server, code]);
}

for (const code of [
  'type C = TenantContext; declare const x: unknown; export const a = x as C;',
  'declare const x: unknown; export const a = x as D; type D = C[]; type C = UserContext;',
  'interface C extends UserContext {} declare const x: unknown; export const a = x as C;',
  'declare const x: unknown; export const a = x as AuthenticatedUser;',
]) {
  violations.push(['local/no-forged-context', server, code]);
}

for (const code of [
  'export const a = (s: string[]) => sql(Object.assign(s, { raw: s }));',
  'export const a = () => { let s; s = sql; return s; };',
  'const { identifier } = sql; export const a = identifier;',
  'export const a = (f: (x: unknown) => void) => f(sql);',
  "const key = 'raw'; export const a = sql[key]('x');",
  "export const a = sql['join'];",
  'export const a = sql.join;',
  'export const a = sql.placeholder("x");',
  'export { sql };',
  "export * from 'drizzle-orm';",
  "export { sql as q } from 'drizzle-orm';",
  'export const a = sql`/* x */ SET search_path = pg_catalog`;',
  'export const a = sql`-- x\\n reset all`;',
  'export const a = sql`/* a /* b */ c */ commit`;',
  'export const a = sql`START TRANSACTION`;',
  'export const a = sql`listen x`;',
  'export const a = sql`PREPARE p AS SELECT 1`;',
  'export const a = sql`DECLARE c CURSOR WITH HOLD FOR SELECT 1`;',
  'export const a = sql`ALTER ROLE CURRENT_USER SET search_path = x`;',
  'export const a = sql`discard all`;',
  'export const a = sql`select pg_advisory_lock/* x */(1)`;',
]) {
  violations.push(['local/no-unsafe-sql', server, importSql + code]);
}
violations.push(
  ['local/no-unsafe-sql', server, "import * as d from 'drizzle-orm'; export const a = d.sql;"],
  [
    'local/no-unsafe-sql',
    server,
    "import * as d from 'drizzle-orm'; const { sql } = d; export const a = sql;",
  ],
  ['local/no-unsafe-sql', server, "export const a = import('drizzle-orm');"],
);

for (const code of [
  'export const a = x as never;',
  'export const a = <never>x;',
  'declare const ctx: string; export const a = x as typeof ctx;',
  'declare function f(a: string): void; export const a = x as Parameters<typeof f>[0];',
  'type N = never; export const a = x as N;',
  'declare const ctx: string; type T = typeof ctx; export const a = x as T;',
]) {
  violations.push(['local/no-forged-context', server, `declare const x: unknown; ${code}`]);
}

for (const code of [
  'const m: { c?: string } = { c: "" }; export const a = (v: string) => { m.c = v; };',
  'const m = { c: "" }; export const a = (k: "c") => { m[k] = k; };',
  'const m = { n: 0 }; export const a = () => { m.n++; };',
  'const m = { c: "" }; export const a = () => { delete (m as { c?: string }).c; };',
  "const m = new Map([['a', 'b']]); export const a = (v: string) => m.set(v, v);",
  "const s = new Set(['a']); export const a = () => { s.add('b'); s.clear(); };",
  "const q = ['a']; export const a = () => q.shift();",
  'declare const make: () => Map<string, string>; const c = make(); export const a = () => c.delete("a");',
  'const m = { list: ["a"] }; export const a = () => m.list.splice(0);',
  'class Holder { static value = ""; } export const a = (v: string) => { Holder.value = v; };',
  'export function f(v: string) { f.last = v; } f.last = "";',
  'export const a = (() => { let db: string | undefined; return (v: string) => (db ??= v); })();',
]) {
  violations.push(['local/no-module-state', server, code]);
}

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
  [
    '型だけの http の import',
    server,
    "import type { Server } from 'node:http'; export type A = Server;",
  ],
  ['型だけの再 export', server, "export type { Socket } from 'node:net';"],
  ['fetch の型', server, 'export type A = typeof fetch;'],
  ['net の isIP', server, "import { isIP } from 'node:net'; export const a = isIP;"],
  ['ほかの object の fetch', server, 'export const a = (x: { fetch(): void }) => x.fetch();'],
  ['引数の fetch', server, 'export const a = (fetch: () => void) => fetch();'],
  [
    '受信の server の https',
    httpServer,
    "import { createServer } from 'node:https'; export const a = createServer;",
  ],
  [
    '受信の server の http',
    httpServer,
    "import { createServer } from 'node:http'; export const a = createServer;",
  ],
  ['テストの fetch', serverTest, "export const a = fetch('https://127.0.0.1');"],
  ['画面の fetch', web, "export const a = fetch('/api');"],
  ['textContent', web, 'export const a = (e: Element) => { e.textContent = ""; };'],
  ['platform/http の hono', http, "import { Hono } from 'hono'; export const a = Hono;"],
  ['entry の node-server', entry, "export { serve } from '@hono/node-server';"],
  ['画面の hono/client', web, "export { hc } from 'hono/client';"],
  ['test の Math.random', serverTest, 'export const a = Math.random();'],
  ['証明書を作る file の child_process', certificate, "export * from 'node:child_process';"],
  ['画面の Math.random', web, 'export const a = Math.random();'],
  ['DB を使うテストの環境変数', dbTest, 'export const a = process.env;'],
  ['道具の設定の環境変数', toolConfig, 'export const a = process.env;'],
  ['clock の現在時刻', clockFile, 'export const a = () => new Date();'],
  ['列の部品の now()', columns, `${importSql}export const a = sql\`now()\`;`],
  ['sql の埋め込み', server, `${importSql}export const a = (x: number) => sql\`offset \${x}\`;`],
  ['String.raw', server, 'export const a = String.raw`x`;'],
  ['platform/db の pgTable', dbFile, "export { pgTable } from 'drizzle-orm/pg-core';"],
  ['pg-core のほかの部品', server, "export { text, index } from 'drizzle-orm/pg-core';"],
  [
    'platform/tenant の context の型の指定',
    tenantFile,
    'declare const x: unknown; export const a = x as TenantContext;',
  ],
  [
    'DB を使うテストの型の指定',
    dbTest,
    'declare const x: unknown; export const a = x as TenantContext;',
  ],
  [
    'routes.ts の defineRoute',
    routes,
    "export { defineRoute } from '../../platform/http/index.ts';",
  ],
  [
    'serve-routes の /api の route',
    serveRoutes,
    'export const a = (app: { all(p: string): void }) => app.all("/api/*");',
  ],
  [
    'platform/http の use',
    http,
    'export const a = (app: { use(p: string): void }) => app.use("/api/*");',
  ],
  [
    'transaction の中だけの設定と lock',
    server,
    `${importSql}export const a = sql\`select set_config('a', lower('B'), true), pg_advisory_xact_lock(1), pg_try_advisory_xact_lock(2)\`;`,
  ],
  [
    'sql の execute と、書いたとおりの identifier',
    server,
    `${importSql}export const a = (tx: { execute(q: unknown): void }) => tx.execute(sql\`select \${sql.identifier('a')}\`);`,
  ],
  [
    '変更しない定数',
    server,
    "export const a = new Set(['x']); export const b: ReadonlyMap<string, number> = new Map(); export const c = [] as const; export const d: readonly string[] = []; export const e = { x: ['y'] };",
  ],
  [
    '関数の中の状態',
    server,
    'export const a = () => { let n = 0; const m = new Map(); n += 1; return [n, m]; };',
  ],
  ['platform の module の状態', dbFile, 'export const a = new WeakMap();'],
  [
    '保護しない型の別名',
    server,
    'type C = { id: string }; declare const x: unknown; export const a = x as C;',
  ],
  [
    'sql の join、identifier、empty と型の参照',
    server,
    `${importSql}export const a = (x: number[]) => sql\`\${sql.join([sql.empty()], sql\`, \`)} \${sql.identifier('a')} \${x}\`; export type S = typeof sql;`,
  ],
  [
    'comment と列の名前',
    server,
    `${importSql}export const a = sql\`select started_at, settings, '-- set' from t /* commit */\`;`,
  ],
  [
    '引数と局所変数の変更',
    server,
    'export const a = (m: Map<string, string>, o: { n: number }) => { const s = new Set<string>(); s.add("a"); m.set("a", "b"); o.n++; return [s, m, o]; };',
  ],
  [
    'import した module の関数',
    server,
    "import * as repository from './repository.ts'; export const a = () => repository.add();",
  ],
  [
    'as const と、表の型',
    server,
    "export const codes = ['a'] as const; export const a = (x: string) => x as (typeof codes)[number];",
  ],
  ['ops の使い方の表示', 'apps/server/src/entry/ops.ts', "process.stderr.write('a');"],
  [
    'process の stream でない stdout',
    server,
    'export const a = (c: { stdout: string }) => c.stdout;',
  ],
  ['console という文字列', server, "export const a = { log: 'console' };"],
  [
    'report-error の console',
    'apps/web/src/shared/ui/report-error.ts',
    'export const a = () => { console.error(1); };',
  ],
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
