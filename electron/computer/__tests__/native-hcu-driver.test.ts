import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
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
      expect(meta?.capabilities).toContain('gui.zoom.native.v1');
      if (process.platform !== 'linux') {
        expect(meta?.capabilities).toContain('ax.batch.64.v1');
        expect(meta?.capabilities).toContain('gui.stale_guard.v1');
      }
      const apps = await driver.discover('', AbortSignal.timeout(5000));
      expect(Array.isArray(apps)).toBe(true);
    } finally {
      await driver.stop();
    }
  });

  it.skipIf(process.platform === 'win32')('preserves valid bounded AX JSON and stops an unresponsive driver', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'xopc-hcu-test-'));
    const binary = join(dir, 'driver');
    const appId = 'com.example.Editor';
    const target = { appId, pid: 1, windowId: '10', processIdentity: 'fixture', width: 800, height: 600, geometryRevision: '1' };
    const window = { ...target, bounds: { x: 0, y: 0, width: 800, height: 600 }, title: 'Draft', isOnScreen: true, onCurrentSpace: true, layer: 0 };
    await writeFile(binary, `#!/usr/bin/env node
const readline = require('node:readline').createInterface({ input: process.stdin });
readline.on('line', line => {
  const { id, method } = JSON.parse(line);
  const window = ${JSON.stringify(window)};
  const record = { role: 'AXButton', label: '数据'.repeat(150), semanticActions: ['activate'] };
  const replies = {
    metadata: { protocolVersion: 'xopc-hcu-driver.v1', hostBundleId: 'fixture', embedded: true, capabilities: [] },
    ax_inspect: { window, elements: Array.from({ length: 200 }, (_, i) => ({ ...record, ref: 'ref-' + i })),
      elementsComplete: true, truncated: false, text: 'ax'.repeat(10_000), treeDigest: 'tree', layoutDigest: 'layout', capturedAtMs: 1 },
    gui_screenshot: { window, imageBase64: 'AQ==', mimeType: 'image/png', width: 800, height: 600,
      scaleFactor: 1, imageToWindow: [1, 0, 0, 1, 0, 0], sha256: 'frame', capturedAtMs: 1 },
  };
  if (replies[method]) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: replies[method] }) + '\\n');
});
`, { mode: 0o700 });
    const driver = new NativeHcuDriver(binary, 'fixture', process.platform, false);
    try {
      const observed = await driver.observe(target, AbortSignal.timeout(5_000));
      expect(observed.summary.length).toBeLessThanOrEqual(24_000);
      expect(JSON.parse(observed.summary)).toMatchObject({ truncated: true, elementsComplete: false });
      expect(JSON.parse(observed.summary).elements.length).toBeGreaterThan(0);
      expect(JSON.parse(observed.fullSummary!).elements).toHaveLength(200);
      await expect(driver.stop()).resolves.toBeUndefined();
    } finally {
      await driver.stop();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
