import { readFileSync } from 'node:fs';
import { buildAppImage, removeAppImages } from './app-image.ts';
import { appUrl, waitForApp } from './app-http.ts';
import { parseAppArgs } from './args.ts';
import type { SlotConfig } from './config.ts';
import { prepareLocalDir, requireSlot, type Context } from './context.ts';
import { guard } from './guard.ts';
import { applyTerraform } from './terraform.ts';
import { verifyApp } from './verify-app.ts';

/** AWS と同じ image を、Floci の ECS と ALB で起動する */
async function start(context: Context, config: SlotConfig): Promise<void> {
  const image = await buildAppImage(context, config);
  await applyTerraform(context, config, {
    app_image: image,
    alb_http_port: String(config.albHttpPort),
    db_ca: readFileSync(context.paths.ca, 'utf8'),
    app_origin: `http://127.0.0.1:${String(config.webPort)}`,
  });
  await waitForApp(config);
  console.log(`アプリを起動しました: ${appUrl(config)}(image: ${image})`);
  await removeAppImages(config, image);
}

export async function app(context: Context, args: string[]): Promise<number> {
  const action = parseAppArgs(args);
  const config = requireSlot(context);
  prepareLocalDir(context.paths);
  await guard(context, config);
  if (action === 'verify') return verifyApp(context, config);
  await start(context, config);
  return 0;
}
