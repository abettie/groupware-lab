import { waitForStopSignal } from './lifecycle.ts';

const stopped = waitForStopSignal();
console.log('worker を起動しました');
await stopped;
console.log('worker を停止しました');
