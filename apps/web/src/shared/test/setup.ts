import '../setup/zod.ts';
import { notifications } from '@mantine/notifications';
import { cleanup, configure } from '@testing-library/react';
import { afterEach, beforeEach, expect, vi } from 'vitest';
import { matchMedia, resetViewport } from './viewport.ts';

// jsdom にないもの
class ResizeObserverStub {
  observe() {
    return undefined;
  }
  unobserve() {
    return undefined;
  }
  disconnect() {
    return undefined;
  }
}
Object.assign(window, {
  matchMedia,
  ResizeObserver: ResizeObserverStub,
  scrollTo: () => undefined,
});
window.HTMLElement.prototype.scrollIntoView = () => undefined;

// 負荷が高いと、lazy の画面を待つ時間が既定の 1 秒を超える
configure({ asyncUtilTimeout: 5000 });

// React の警告(act、key など)を残さない
beforeEach(() => {
  vi.spyOn(console, 'error');
  vi.spyOn(console, 'warn');
});

afterEach(() => {
  cleanup();
  notifications.clean();
  resetViewport();
  const messages = [console.error, console.warn].flatMap((log) => vi.mocked(log).mock.calls);
  vi.restoreAllMocks();
  expect(messages).toEqual([]);
});
