import { serve } from '@hono/node-server';
import { loadConfigFromProcess } from '../platform/config/index.ts';
import { createApp } from '../platform/http/app.ts';

const config = loadConfigFromProcess();

serve({ fetch: createApp().fetch, hostname: config.host, port: config.port }, (info) => {
  console.log(`API を起動しました: http://${info.address}:${String(info.port)}`);
});
