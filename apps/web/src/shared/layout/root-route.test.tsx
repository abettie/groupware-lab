import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderPage } from '../test/render.tsx';

describe('rootRoute', () => {
  it('lazy の route を最初に開くと、読み込み中を表示してから画面を出す', async () => {
    let load: () => void = () => undefined;
    const loaded = new Promise<void>((resolve) => {
      load = resolve;
    });
    renderPage([
      {
        path: '/',
        lazy: async () => {
          await loaded;
          return { Component: () => <p>分割した画面</p> };
        },
      },
    ]);

    expect(screen.getByRole('status').textContent).toBe('読み込んでいます');
    load();
    expect(await screen.findByText('分割した画面')).toBeDefined();
  });
});
