import { createLogger } from '../platform/log/index.ts';
import { logUncaughtExceptions, waitForStopSignal } from './lifecycle.ts';

const log = createLogger({ service: 'worker' });
logUncaughtExceptions(log);
const stopped = waitForStopSignal();
log.info('worker_started');
await stopped;
log.info('worker_stopped');
