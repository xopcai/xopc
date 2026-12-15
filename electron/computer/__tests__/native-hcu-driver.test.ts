import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ComputerDriverNotDispatchedError } from '../../../src/computer/broker.js';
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
  it('reopens the handed-back window by the original PID even with duplicate bundle IDs', async () => {
    const driver = new NativeHcuDriver(binary, 'fixture', 'darwin', false);
    const target = { appId: 'com.example.Editor', pid: 12, windowId: '42', processIdentity: 'original',
      width: 800, height: 600, geometryRevision: 'original-geometry' };
    const window = { ...target, bounds: { x: 20, y: 30, width: 900, height: 650 },
      title: 'Original', isOnScreen: true, onCurrentSpace: true, layer: 0 };
    const rpc = vi.fn(async (method: string) => method === 'list_windows'
      ? { windows: [{ ...window, pid: 13, processIdentity: 'duplicate' }, window] }
      : { ok: true });
    Object.assign(driver, { ensureStarted: async () => {}, rpc });
    const signal = new AbortController().signal;

    await expect(driver.resolveTakeoverTarget(target, signal)).resolves.toMatchObject({
      pid: target.pid, processIdentity: target.processIdentity, windowId: target.windowId, width: 900, height: 650,
    });
    expect(rpc).toHaveBeenLastCalledWith('list_windows', { pid: target.pid, includeChildSurfaces: false }, signal);
    expect(rpc.mock.calls.map(([method]) => method)).not.toContain('list_apps');

    rpc.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ windows: [{ ...window, processIdentity: 'reused-pid' }] });
    await expect(driver.resolveTakeoverTarget(target, signal)).rejects.toThrow('COMPUTER_TAKEOVER_TARGET_CHANGED');
  });

  it('validates Windows background shapes before dispatch', () => {
    const driver = new NativeHcuDriver(binary, 'fixture', 'win32', false);
    const point = { x: 10, y: 10 };
    expect(() => driver.validateAction({ kind: 'batch', actions: [
      { kind: 'typeText', text: 'append', point },
      { kind: 'click', button: 'left', count: 1, point },
      { kind: 'pressKeys', keys: ['End'] },
      { kind: 'pressKeys', keys: ['Backspace'] },
      { kind: 'wait', durationMs: 10 },
    ] })).not.toThrow();
    expect(() => driver.validateAction({ kind: 'pressKeys', keys: ['Control', 'Backspace'] })).toThrow('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
    expect(() => driver.validateAction({ kind: 'pressKeys', keys: ['Enter'] })).toThrow('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
    expect(() => driver.validateAction({ kind: 'click', button: 'right', count: 1, point })).toThrow('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
    expect(() => driver.validateAction({ kind: 'click', button: 'left', count: 2, point })).toThrow('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
    expect(() => driver.validateAction({ kind: 'click', button: 'left', count: 1, point, modifiers: ['shift'] })).toThrow('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
    expect(() => driver.validateAction({ kind: 'hover', point })).toThrow('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
  });

  it('authorizes Windows setValue from the current AX observation and binds background keyboard input', async () => {
    const driver = new NativeHcuDriver(binary, 'fixture', 'win32', false);
    const target = { appId: 'fixture', pid: 1, windowId: '10', processIdentity: 'fixture', width: 800, height: 600, geometryRevision: '1' };
    const window = { ...target, bounds: { x: 0, y: 0, width: 800, height: 600 }, title: 'Draft', isOnScreen: true, onCurrentSpace: true, layer: 0 };
    const frame = { window, imageBase64: 'AQ==', mimeType: 'image/png', width: 800, height: 600, scaleFactor: 1,
      imageToWindow: [1, 0, 0, 1, 0, 0], sha256: 'frame', capturedAtMs: 1 };
    const writable = { ref: 'field', focused: true, inputAllowed: true, password: false, readOnly: false, enabled: true, semanticActions: ['setValue'] };
    const ax = { window, elements: [writable, { ...writable, ref: 'password', password: true }, { ...writable, ref: 'readonly', readOnly: true },
      { ...writable, ref: 'unverified', semanticActions: [] }, { ...writable, ref: 'disabled', enabled: false }],
    elementsComplete: true, truncated: false, text: '', treeDigest: 'tree', layoutDigest: 'layout', capturedAtMs: 1 };
    let failAx = false;
    let failFrame = false;
    const rpc = vi.fn(async (method: string) => {
      if (method === 'ax_inspect') {
        if (failAx) throw new Error('AX unavailable');
        return ax;
      }
      if (method === 'gui_screenshot') {
        if (failFrame) throw new Error('capture unavailable');
        return frame;
      }
      return { ok: true, steps: [{ index: 0, dispatch: 'completed' }] };
    });
    Object.assign(driver, { ensureStarted: async () => {}, rpc });
    const signal = new AbortController().signal;
    const text = { kind: 'setValue' as const, ref: 'field', text: 'replacement' };
    const point = { x: 10, y: 10 };
    await expect(driver.observe(target, signal)).resolves.toMatchObject({ focusedEditableRef: 'field' });
    expect(() => driver.validateAction(text)).not.toThrow();
    for (const ref of ['password', 'readonly', 'unverified', 'disabled', 'absent']) {
      const unsafe = { ...text, ref };
      expect(() => driver.validateAction(unsafe)).toThrow('COMPUTER_EDITABLE_TARGET_REQUIRED');
      expect(() => driver.validateAction({ kind: 'batch', actions: [text, unsafe] })).toThrow('COMPUTER_EDITABLE_TARGET_REQUIRED');
      expect(() => driver.validateAction({ kind: 'batch', actions: [{ kind: 'wait', durationMs: 1 }, unsafe] })).toThrow('COMPUTER_EDITABLE_TARGET_REQUIRED');
    }
    await driver.perform(target, { kind: 'pressKeys', keys: ['end'] }, signal);
    expect(rpc).toHaveBeenLastCalledWith('gui_batch', expect.objectContaining({
      actions: [{ kind: 'pressKeys', keys: ['end'], expectedFocusedRef: 'field' }],
    }), signal);
    await driver.perform(target, { kind: 'typeText', text: 'text' }, signal);
    expect(rpc).toHaveBeenLastCalledWith('gui_batch', expect.objectContaining({
      actions: [{ kind: 'typeText', text: 'text', expectedFocusedRef: 'field' }],
    }), signal);
    await driver.perform(target, { kind: 'typeText', text: 'text', point }, signal);
    expect(rpc).toHaveBeenLastCalledWith('gui_batch', expect.objectContaining({
      actions: [{ kind: 'typeText', text: 'text', point }],
    }), signal);
    await driver.setDeliveryMode('managed_foreground', signal);
    await driver.perform(target, { kind: 'pressKeys', keys: ['end'] }, signal);
    expect(rpc).toHaveBeenLastCalledWith('gui_batch', expect.objectContaining({
      actions: [{ kind: 'pressKeys', keys: ['end'] }],
    }), signal);
    failAx = true;
    expect((await driver.observe(target, signal)).focusedEditableRef).toBeUndefined();
    expect(() => driver.validateAction(text)).toThrow('COMPUTER_EDITABLE_TARGET_REQUIRED');
    failAx = false;
    await driver.observe(target, signal);
    failFrame = true;
    await expect(driver.observe(target, signal)).rejects.toThrow('capture unavailable');
    expect(() => driver.validateAction(text)).toThrow('COMPUTER_EDITABLE_TARGET_REQUIRED');
  });

  it.each(['win32', 'darwin'] as const)('requires a full native reply before reporting no %s GUI dispatch', async platform => {
    const driver = new NativeHcuDriver(binary, 'fixture', platform, false);
    const target = { appId: 'fixture', pid: 1, windowId: '10', processIdentity: 'fixture', width: 800, height: 600, geometryRevision: '1' };
    const code = platform === 'win32' ? 'COMPUTER_BACKGROUND_INPUT_UNSUPPORTED' : 'COMPUTER_WINDOW_NOT_FOCUSED';
    const rpc = vi.fn();
    Object.assign(driver, { ensureStarted: async () => {}, lastTarget: target, rpc });
    const action = { kind: 'batch' as const, actions: [
      { kind: 'pressKeys' as const, keys: ['End'] }, { kind: 'pressKeys' as const, keys: ['Backspace'] },
    ] };
    const signal = new AbortController().signal;
    rpc.mockResolvedValueOnce({ ok: false, errorCode: code, steps: [
      { index: 0, dispatch: 'notStarted' }, { index: 1, dispatch: 'notStarted' },
    ] });
    await expect(driver.perform(target, action, signal)).rejects.toBeInstanceOf(ComputerDriverNotDispatchedError);
    for (const steps of [
      [{ index: 0, dispatch: 'notStarted' }],
      [{ index: 0, dispatch: 'notStarted' }, { index: 0, dispatch: 'notStarted' }],
      [{ index: 0, dispatch: 'completed' }, { index: 1, dispatch: 'notStarted' }],
      [{ index: 0, dispatch: 'unknown' }, { index: 1, dispatch: 'notStarted' }],
    ]) {
      rpc.mockResolvedValueOnce({ ok: false, errorCode: code, steps });
      const error = await driver.perform(target, action, signal).catch(error => error);
      expect(error).toEqual(new Error(code));
      expect(error).not.toBeInstanceOf(ComputerDriverNotDispatchedError);
    }
  });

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
      const observed = await driver.observe(target, AbortSignal.timeout(10_000));
      expect(observed.summary.length).toBeLessThanOrEqual(24_000);
      expect(JSON.parse(observed.summary)).toMatchObject({ truncated: true, elementsComplete: false });
      expect(JSON.parse(observed.summary).elements.length).toBeGreaterThan(0);
      expect(JSON.parse(observed.fullSummary!).elements).toHaveLength(200);
      await expect(driver.stop()).resolves.toBeUndefined();
    } finally {
      await driver.stop();
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
