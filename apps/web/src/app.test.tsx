import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './app.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('App', () => {
  it('応答を待つ間は確認中と表示する', () => {
    vi.stubGlobal('fetch', () => new Promise<Response>(() => undefined));
    render(<App />);

    expect(screen.getByRole('status').textContent).toBe('確認しています');
  });

  it('API が ok を返したら接続できたと表示する', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ status: 'ok' })));
    render(<App />);

    expect(await screen.findByText('API に接続しました')).toBeDefined();
  });

  it.each([
    ['通信に失敗した', () => Promise.reject(new TypeError('network'))],
    ['エラーの status が返った', () => Promise.resolve(new Response(null, { status: 500 }))],
    ['定義と違う応答が返った', () => Promise.resolve(Response.json({ status: 'ng' }))],
  ])('%s場合は接続できないと表示する', async (_name, fetchStub) => {
    vi.stubGlobal('fetch', fetchStub);
    render(<App />);

    expect(await screen.findByText('API に接続できません')).toBeDefined();
  });
});
