import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// 分割送信の条件を外せるのは local だけ(infra/modules/permissions)
describe.each(['dev', 'prod'])('envs/%s の分割送信の許可', (env) => {
  const directory = new URL(`../../infra/envs/${env}/`, import.meta.url);

  it('条件を外す指定を書かない', () => {
    const files = readdirSync(directory).filter((name) => /\.tf(\.json)?$/.test(name));
    expect(files).toContain('main.tf');
    for (const name of files) {
      const code = readFileSync(new URL(name, directory), 'utf8').replace(/^\s*(#|\/\/).*$/gm, '');
      expect(code, name).not.toContain('restrict_multipart_upload');
    }
  });
});
