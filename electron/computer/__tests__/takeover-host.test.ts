import { randomUUID } from 'node:crypto';

import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import type { ComputerBroker } from '../../../src/computer/broker.js';
import type { NativeHcuDriver } from '../native-hcu-driver.js';
import { ComputerTakeoverHost } from '../takeover-host.js';
import { startComputerTakeoverMedia } from '../takeover-media.js';

vi.mock('electron', () => ({ dialog: { showMessageBox: vi.fn(async () => ({ response: 1 })) } }));
vi.mock('../takeover-media.js', () => ({ startComputerTakeoverMedia: vi.fn() }));

describe('Computer Takeover on the desktop', () => {
  it.each(['normal', 'resized', 'in-flight', 'revoked'] as const)(
    'gates native input and handback with a %s session', async scenario => {
    const requestId = randomUUID();
    const conversationId = randomUUID();
    const computerSessionId = randomUUID();
    const targetReference = randomUUID();
    const target = { appId: 'fixture', pid: 1, processIdentity: 'p', windowId: '3', width: 800, height: 600, geometryRevision: 'g' };
    const controller = new AbortController();
    const stopped = Promise.withResolvers<void>();
    const authority = { target, runId: 'agent-run', appName: 'Fixture', computerSessionId, conversationId };
    const release = vi.fn(() => stopped.promise);
    const validateTarget = vi.fn(async () => {});
    const reserve = vi.fn(async () => ({ target, targetReference, signal: controller.signal, validateTarget, release }));
    const prepare = vi.fn(async () => {});
    const focus = vi.fn(async () => {});
    const pending = Promise.withResolvers<void>();
    const click = vi.fn(async () => { if (scenario !== 'normal') await pending.promise; });
    const send = vi.fn();
    const channel = { close: vi.fn(), sendControl: vi.fn(), signal: vi.fn() };
    let capture: Parameters<typeof startComputerTakeoverMedia>[0] | undefined;
    vi.mocked(startComputerTakeoverMedia).mockImplementation(async options => {
      capture = options;
      options.onCaptureSize?.(640, 480);
      options.onConnection(true);
      return channel;
    });
    const host = new ComputerTakeoverHost({
      broker: { previewAuthority: () => authority, reserveTakeover: reserve } as unknown as ComputerBroker,
      driver: { prepareTakeoverWindow: prepare, focusTakeoverWindow: focus, clickTakeoverWindow: click } as unknown as NativeHcuDriver,
      window: () => ({ isDestroyed: () => false }) as BrowserWindow,
      available: () => true,
      language: () => 'en',
    });

    host.receive({ type: 'requested', requestId, conversationId, runId: authority.runId, viewer: 'Harmony' }, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'authorized', requestId, computerSessionId, targetReference }));
    expect(prepare).toHaveBeenCalledWith(target, expect.any(AbortSignal));
    host.receive({ type: 'accepted', requestId, ice: { iceServers: [], iceTransportPolicy: 'all' } }, send);
    await vi.waitFor(() => expect(capture).toBeDefined());
    const clickFrame = JSON.stringify({ type: 'click', requestId, seq: 1, x: 0.4, y: 0.3 });
    capture!.onControl(clickFrame);
    expect(click).not.toHaveBeenCalled();
    host.receive({ type: 'activate', requestId }, send);
    await vi.waitFor(() => expect(channel.sendControl).toHaveBeenCalledWith(JSON.stringify({ type: 'active', requestId })));
    if (scenario === 'resized') {
      capture!.onCaptureSize?.(640, 360);
      capture!.onControl(clickFrame);
      expect(click).not.toHaveBeenCalled();
      expect(channel.close).toHaveBeenCalledOnce();
      stopped.resolve();
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'close', requestId }));
      return;
    }
    capture!.onControl(clickFrame);
    capture!.onControl(clickFrame);
    if (scenario !== 'normal') {
      host.receive({ type: 'release', requestId }, send);
      expect(channel.close).toHaveBeenCalledOnce();
      expect(release).not.toHaveBeenCalled();
      expect(click).toHaveBeenCalledOnce();
      if (scenario === 'revoked') host.close(false);
      pending.resolve();
      stopped.resolve();
      await vi.waitFor(() => expect(send).toHaveBeenCalledWith({
        type: scenario === 'revoked' ? 'close' : 'released', requestId,
      }));
      expect(release).toHaveBeenCalledExactlyOnceWith(scenario !== 'revoked');
      return;
    }
    await vi.waitFor(() => expect(channel.sendControl).toHaveBeenCalledWith(JSON.stringify({ type: 'ack', seq: 1, ok: true })));
    expect(click).toHaveBeenCalledOnce();

    host.receive({ type: 'release', requestId }, send);
    expect(channel.close).toHaveBeenCalledOnce();
    expect(capture!.signal.aborted).toBe(true);
    await vi.waitFor(() => expect(release).toHaveBeenCalledWith(true));
    expect(send).not.toHaveBeenCalledWith({ type: 'released', requestId });
    stopped.resolve();
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'released', requestId }));
  });

  it('activates when activate arrives before control_open', async () => {
    const requestId = randomUUID();
    const conversationId = randomUUID();
    const computerSessionId = randomUUID();
    const targetReference = randomUUID();
    const target = { appId: 'fixture', pid: 1, processIdentity: 'p', windowId: '3', width: 800, height: 600, geometryRevision: 'g' };
    const controller = new AbortController();
    const authority = { target, runId: 'agent-run', appName: 'Fixture', computerSessionId, conversationId };
    const reserve = vi.fn(async () => ({ target, targetReference, signal: controller.signal, validateTarget: vi.fn(async () => {}), release: vi.fn(async () => {}) }));
    const focus = vi.fn(async () => {});
    const send = vi.fn();
    const channel = { close: vi.fn(), sendControl: vi.fn(), signal: vi.fn() };
    let capture: Parameters<typeof startComputerTakeoverMedia>[0] | undefined;
    vi.mocked(startComputerTakeoverMedia).mockImplementation(async options => {
      capture = options;
      options.onCaptureSize?.(640, 480);
      return channel;
    });
    const host = new ComputerTakeoverHost({
      broker: { previewAuthority: () => authority, reserveTakeover: reserve } as unknown as ComputerBroker,
      driver: { prepareTakeoverWindow: vi.fn(async () => {}), focusTakeoverWindow: focus, clickTakeoverWindow: vi.fn(async () => {}) } as unknown as NativeHcuDriver,
      window: () => ({ isDestroyed: () => false }) as BrowserWindow,
      available: () => true,
      language: () => 'en',
    });

    host.receive({ type: 'requested', requestId, conversationId, runId: authority.runId, viewer: 'Harmony' }, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'authorized', requestId, computerSessionId, targetReference }));
    host.receive({ type: 'accepted', requestId, ice: { iceServers: [], iceTransportPolicy: 'all' } }, send);
    await vi.waitFor(() => expect(capture).toBeDefined());
    host.receive({ type: 'activate', requestId }, send);
    expect(focus).not.toHaveBeenCalled();
    capture!.onConnection(true);
    await vi.waitFor(() => expect(channel.sendControl).toHaveBeenCalledWith(JSON.stringify({ type: 'active', requestId })));
    expect(focus).toHaveBeenCalledOnce();
  });

  it('dispatches rich takeover input (scroll, type, key) and honors 10-minute pre-authorization', async () => {
    const { dialog } = await import('electron');
    vi.mocked(dialog.showMessageBox).mockReset();
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 2, checkboxChecked: false });

    const requestId1 = randomUUID();
    const requestId2 = randomUUID();
    const conversationId = randomUUID();
    const computerSessionId = randomUUID();
    const targetReference = randomUUID();
    const target = { appId: 'fixture', pid: 1, processIdentity: 'p', windowId: '3', width: 800, height: 600, geometryRevision: 'g' };
    const authority = { target, runId: 'agent-run', appName: 'Fixture', computerSessionId, conversationId };
    const reserve = vi.fn(async () => ({
      target, targetReference, signal: new AbortController().signal, validateTarget: vi.fn(async () => {}), release: vi.fn(async () => {}),
    }));
    const dispatchTakeoverInput = vi.fn(async () => {});
    const send = vi.fn();
    const channel = { close: vi.fn(), sendControl: vi.fn(), signal: vi.fn() };
    let capture: Parameters<typeof startComputerTakeoverMedia>[0] | undefined;
    vi.mocked(startComputerTakeoverMedia).mockImplementation(async options => {
      capture = options;
      options.onCaptureSize?.(1280, 960);
      options.onConnection(true);
      return channel;
    });
    const host = new ComputerTakeoverHost({
      broker: { previewAuthority: () => authority, reserveTakeover: reserve } as unknown as ComputerBroker,
      driver: {
        prepareTakeoverWindow: vi.fn(async () => {}),
        focusTakeoverWindow: vi.fn(async () => {}),
        clickTakeoverWindow: vi.fn(async () => {}),
        dispatchTakeoverInput,
      } as unknown as NativeHcuDriver,
      window: () => ({ isDestroyed: () => false }) as BrowserWindow,
      available: () => true,
      language: () => 'en',
    });

    host.receive({ type: 'requested', requestId: requestId1, conversationId, runId: authority.runId, viewer: 'Phone', viewerKey: 'a'.repeat(64) }, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'authorized', requestId: requestId1, computerSessionId, targetReference }));
    host.receive({ type: 'accepted', requestId: requestId1, ice: { iceServers: [], iceTransportPolicy: 'all' } }, send);
    await vi.waitFor(() => expect(capture).toBeDefined());
    host.receive({ type: 'activate', requestId: requestId1 }, send);
    await vi.waitFor(() => expect(channel.sendControl).toHaveBeenCalledWith(JSON.stringify({ type: 'active', requestId: requestId1 })));

    capture!.onControl(JSON.stringify({ type: 'type', requestId: requestId1, seq: 1, text: 'hello' }));
    await vi.waitFor(() => expect(dispatchTakeoverInput).toHaveBeenCalledWith(target, expect.objectContaining({ type: 'type', text: 'hello' }), expect.any(AbortSignal)));

    host.receive({ type: 'closed', requestId: requestId1, reason: 'ended' }, send);
    await vi.waitFor(() => expect(reserve).toHaveBeenCalledTimes(1));

    // Second request for the same device, conversation and window reuses 10-minute pre-authorization without prompting again.
    host.receive({ type: 'requested', requestId: requestId2, conversationId, runId: authority.runId, viewer: 'Phone', viewerKey: 'a'.repeat(64) }, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'authorized', requestId: requestId2, computerSessionId, targetReference }));
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);

    host.receive({ type: 'closed', requestId: requestId2, reason: 'ended' }, send);
    await vi.waitFor(() => expect(reserve).toHaveBeenCalledTimes(2));
    target.windowId = '4';
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false });
    const otherWindowId = randomUUID();
    host.receive({ type: 'requested', requestId: otherWindowId, conversationId, runId: authority.runId,
      viewer: 'Phone', viewerKey: 'a'.repeat(64) }, send);
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith({ type: 'close', requestId: otherWindowId }));
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(2);
    expect(reserve).toHaveBeenCalledTimes(2);
    target.windowId = '3';
    vi.mocked(dialog.showMessageBox).mockResolvedValueOnce({ response: 0, checkboxChecked: false });
    host.receive({ type: 'requested', requestId: randomUUID(), conversationId, runId: authority.runId,
      viewer: 'Phone', viewerKey: 'b'.repeat(64) }, send);
    await vi.waitFor(() => expect(dialog.showMessageBox).toHaveBeenCalledTimes(3));
    expect(reserve).toHaveBeenCalledTimes(2);
  });
});
