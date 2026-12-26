import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { awsClient } from './aws.ts';
import type { Check } from './check.ts';
import { flociContainer, type SlotConfig } from './config.ts';
import { prepareLocalDir, requireSlot, type Context } from './context.ts';
import { inspectContainer, namespaceResources } from './docker.ts';
import { guard } from './guard.ts';
import { verifyDatabase } from './verify-db.ts';
import { verifyGateway } from './verify-gateway.ts';
import { verifySafety } from './verify-safety.ts';
import { verifyS3 } from './verify-s3.ts';

async function publishedOnLoopbackOnly(config: SlotConfig): Promise<boolean> {
  const names = await namespaceResources(config.namespace, 'container');
  const containers = await Promise.all(names.map(inspectContainer));
  const bindings = containers.flatMap((container) => container?.bindings ?? []);
  return (
    names.includes(flociContainer(config)) &&
    bindings.length > 0 &&
    bindings.every((binding) => binding.hostIp === '127.0.0.1')
  );
}

export async function verify(context: Context): Promise<number> {
  const config = requireSlot(context);
  prepareLocalDir(context.paths);
  await guard(context, config);
  let failed = 0;
  const check: Check = async (name, work) => {
    let passed = false;
    let reason = '';
    try {
      passed = await work();
    } catch (error) {
      reason = error instanceof Error ? ` (${error.message})` : '';
    }
    if (!passed) failed += 1;
    console.log(`${passed ? 'PASS' : 'FAIL'} ${name}${reason}`);
  };
  const temporary = mkdtempSync(join(tmpdir(), 'gwlab-verify-'));
  try {
    await verifyS3(awsClient(context, config), config, temporary, check);
    await verifyGateway(awsClient(context, config), config, check);
    await verifyDatabase(context, config, check);
    await check('公開している port はすべて 127.0.0.1', () => publishedOnLoopbackOnly(config));
    await verifySafety(context, config, temporary, check);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  return failed === 0 ? 0 : 1;
}
