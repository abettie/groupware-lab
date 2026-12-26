import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { composeImages, MAX_SLOT, slotConfig } from './config.ts';

const slots = Array.from({ length: MAX_SLOT + 1 }, (_, slot) => slotConfig(slot));

describe('slotConfig', () => {
  it('slot ごとに 100 ずつずらす', () => {
    expect(slotConfig(2)).toEqual({
      slot: 2,
      namespace: 'gwlab-2',
      apiPort: 4766,
      rdsPortBase: 7201,
      rdsPortMax: 7203,
      albHttpPort: 8280,
      albHttpsPort: 8643,
      appPort: 3200,
      webPort: 5373,
    });
  });

  it('どの slot の port も重ならない', () => {
    const ports = slots.flatMap((c) => [
      ...[c.apiPort, c.albHttpPort, c.albHttpsPort, c.appPort, c.webPort],
      ...[c.rdsPortBase, c.rdsPortBase + 1, c.rdsPortMax],
    ]);
    expect(new Set(ports).size).toBe(ports.length);
  });
});

describe('composeImages', () => {
  it('compose.yaml から digest つきの image を読む', () => {
    const images = composeImages(fileURLToPath(new URL('../../compose.yaml', import.meta.url)));
    expect(images.flociVersion).toBe('2.7.0');
    expect(images.floci).toMatch(/^floci\/floci:2\.7\.0@sha256:/);
    expect(images.postgres).toMatch(/^postgres:18\.7-alpine@sha256:/);
  });
});
