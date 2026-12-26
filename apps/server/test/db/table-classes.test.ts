import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadTableClasses } from '../../src/platform/ops/tables.ts';

const directory = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const fixture = (name: string) => directory(`../support/table-classes/${name}`);

describe('table の区分の読み込み', () => {
  it('src の定義を、置き場所ごとに読む', async () => {
    const source = directory('../../src');
    expect((await loadTableClasses(source, 'tenant')).get('tenant_info')).toBe('readOnly');
    expect((await loadTableClasses(source, 'control')).get('tenants')).toBe('entity');
  });

  it('schema/ に分けた定義も読む', async () => {
    expect(await loadTableClasses(fixture('split'), 'tenant')).toEqual(
      new Map([['items', 'relation']]),
    );
  });

  it('置き場所と種類が違えば失敗する', async () => {
    await expect(loadTableClasses(fixture('placement'), 'control')).rejects.toThrow(
      'controlTable で定義してください',
    );
  });

  it('名前の重複は失敗する', async () => {
    await expect(loadTableClasses(fixture('duplicate'), 'tenant')).rejects.toThrow('重複');
  });
});
