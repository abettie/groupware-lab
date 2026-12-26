import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderPage } from '../test/render.tsx';
import { Page } from './page.tsx';
import { safePath } from './safe-path.ts';

describe('safePath', () => {
  it.each(['//example.com', '/\\example.com', '/\t/example.com', '/\n\\example.com'] as const)(
    '%j は / に置き換える',
    (to) => {
      expect(safePath(to)).toBe('/');
    },
  );

  it.each(['/', '/posts', '/posts?q=//a', '/a//b'] as const)('%j はそのまま', (to) => {
    expect(safePath(to)).toBe(to);
  });

  it.each(['', 'https://example.com', 'javascript:alert(1)', 'posts', ' //example.com'])(
    '`/` で始まらない %j は / に置き換える',
    (to) => {
      // @ts-expect-error -- 型を通り抜けた値でも止めること
      expect(safePath(to)).toBe('/');
    },
  );

  it('戻る link は外に出ない', () => {
    renderPage(
      <Page title="x" backTo={{ to: '//example.com', label: '戻る' }}>
        x
      </Page>,
    );

    expect(screen.getByRole('link', { name: '← 戻る' }).getAttribute('href')).toBe('/');
  });
});
