import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NativeHcuDriver } from '../native-hcu-driver.js';

const binary = join(
  process.cwd(),
  'native',
  'xopc-desktop-driver',
  'target',
  'debug',
  process.platform === 'win32' ? 'xopc-desktop-driver.exe' : 'xopc-desktop-driver',
);

describe('NativeHcuDriver (Rust xopc-desktop-driver)', () => {
  it.skipIf(!existsSync(binary))('handshakes metadata, discovers running apps, and shuts down cleanly', async () => {
    const driver = new NativeHcuDriver(binary, 'ai.xopc.xopc', process.platform, false);
    try {
      await driver.warmup();
      const meta = driver.getCapabilities();
      expect(meta?.protocolVersion).toBe('xopc-hcu-driver.v1');
      expect(meta?.capabilities).toContain('ax.batch.64.v1');
      expect(meta?.capabilities).toContain('gui.zoom.native.v1');
      expect(meta?.capabilities).toContain('gui.stale_guard.v1');
      const apps = await driver.discover('', AbortSignal.timeout(5000));
      expect(Array.isArray(apps)).toBe(true);
    } finally {
      await driver.stop();
    }
  });
});
