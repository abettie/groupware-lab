import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const cwd = fileURLToPath(new URL('../..', import.meta.url));
const eslint = new ESLint({ cwd, overrideConfig: tseslint.configs.disableTypeChecked });

async function reported(code: string, filePath: string): Promise<boolean> {
  const results = await eslint.lintText(code, { filePath });
  const messages = results.flatMap((result) => result.messages);
  const fatal = messages.find((message) => message.fatal);
  if (fatal) throw new Error(fatal.message);
  return messages.some((message) => message.ruleId === 'local/no-schema-reexport');
}

const feature = 'apps/server/src/features/bbs/schema.ts';
const platform = 'apps/server/src/platform/directory/schema.ts';
const barrel = 'apps/server/src/features/bbs/schema/index.ts';
const part = 'apps/server/src/features/bbs/schema/posts.ts';
const other = "'../../platform/auth/schema.ts'";

describe('no-schema-reexport', () => {
  it.each([
    [feature, `export { users } from ${other};`],
    [feature, `export * from ${other};`],
    [feature, `export * as auth from ${other};`],
    [platform, `export { users } from '../auth/schema.ts';`],
    [feature, `import { users } from ${other}; export { users };`],
    [feature, `import { users } from ${other}; export { users as authors };`],
    [feature, `import * as auth from ${other}; export const users = auth.users;`],
    [feature, `import { users } from ${other}; export default users;`],
    [part, `export { users } from '../../../platform/auth/schema.ts';`],
    [barrel, `export * from ${other};`],
    [barrel, `export * from './../../files/schema.ts';`],
  ])('%s の %s を禁止する', async (filePath, code) => {
    expect(await reported(code, filePath)).toBe(true);
  });

  it.each([
    [feature, `import { users } from ${other}; export const id = () => users.id;`],
    [feature, `export type { User } from ${other};`],
    [feature, 'const posts = 1; export { posts };'],
    [barrel, "export * from './posts.ts';"],
    [barrel, "import { posts } from './posts.ts'; export { posts };"],
    ['apps/server/src/features/bbs/service.ts', `export { users } from ${other};`],
  ])('%s の %s は許す', async (filePath, code) => {
    expect(await reported(code, filePath)).toBe(false);
  });
});
