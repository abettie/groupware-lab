import { setTimeout as sleep } from 'node:timers/promises';
import type { SlotConfig } from './config.ts';

export const appUrl = (config: SlotConfig) => `http://127.0.0.1:${String(config.albHttpPort)}`;

export async function waitForApp(config: SlotConfig): Promise<void> {
  const deadline = performance.now() + 120_000;
  while (performance.now() < deadline) {
    try {
      const response = await fetch(`${appUrl(config)}/api/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status === 200) return;
    } catch {
      // ALB の listener ができるまでは接続できない
    }
    await sleep(500);
  }
  throw new Error('ALB 経由の health check が成功しません');
}
