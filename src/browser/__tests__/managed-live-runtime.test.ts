import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BrowserInteractiveInput, ManagedBrowserFrame, ManagedBrowserLiveHandle, ManagedWebRtcPublisherSession } from '../drivers/browser-driver.js';
import { MANAGED_BROWSER_CONTROL_LEASE_MS, ManagedBrowserLiveRuntime } from '../managed-live-runtime.js';

function createFixture() {
  let frameHandler: ((frame: ManagedBrowserFrame) => void) | undefined;
  const stopScreencast = vi.fn().mockResolvedValue(undefined);
  const dispatchInput = vi.fn<(input: BrowserInteractiveInput) => Promise<void>>().mockResolvedValue(undefined);
  const invalidateRefs = vi.fn();
  const handle: ManagedBrowserLiveHandle = {
    sessionId: 'browser-sess-1',
    getViewport: () => ({ width: 1280, height: 720, version: 1 }),
    getUrl: () => 'https://app.example.test/login',
    getTitle: async () => 'Sign in',
    startScreencast: vi.fn(async (onFrame) => {
      frameHandler = onFrame;
      return stopScreencast;
    }),
    dispatchInput,
    invalidateRefs,
  };
  let runActive = true;
  const waitForIdle = vi.fn().mockResolvedValue(undefined);
  const pinSession = vi.fn();
  const unpinSession = vi.fn();
  const setHumanControlled = vi.fn();
  const suspendForTakeover = vi.fn();
  const resumeBrowserAssistance = vi.fn();

  const runtime = new ManagedBrowserLiveRuntime({
    isRunActive: () => runActive,
    waitForIdle,
    pinSession,
    unpinSession,
    setHumanControlled,
    suspendForTakeover,
    resumeBrowserAssistance,
  });

  const conversationId = 'conv-managed-1';
  runtime.setSource(conversationId, {
    browserSessionId: 'browser-sess-1',
    handle,
    url: 'https://app.example.test/login',
    title: 'Sign in',
  });

  return {
    runtime,
    conversationId,
    handle,
    emitFrame: (tag: number) => frameHandler?.({
      bytes: Uint8Array.from([0xff, 0xd8, tag, 0xff, 0xd9]),
      width: 1280,
      height: 720,
      timestamp: Date.now(),
    }),
    stopScreencast,
    dispatchInput,
    invalidateRefs,
    waitForIdle,
    pinSession,
    unpinSession,
    setHumanControlled,
    suspendForTakeover,
    resumeBrowserAssistance,
    setRunActive: (next: boolean) => { runActive = next; },
  };
}

afterEach(() => vi.useRealTimers());

describe('ManagedBrowserLiveRuntime', () => {
  it('does not grant a pending takeover to a disconnected viewer', async () => {
    const f = createFixture();
    const idle = Promise.withResolvers<void>();
    f.waitForIdle.mockReturnValueOnce(idle.promise);
    let connected = true;
    try {
      const grant = f.runtime.takeover(f.conversationId,
        { actorKey: 'phone', principalId: 'user', deviceName: 'Phone' }, 'browser-sess-1', undefined, () => connected);
      expect(f.waitForIdle).toHaveBeenCalledOnce();
      connected = false;
      idle.resolve();
      await expect(grant).rejects.toMatchObject({ code: 'BROWSER_CONTROL_LOST' });
      expect(f.setHumanControlled).toHaveBeenLastCalledWith(f.conversationId, false);
      expect(f.suspendForTakeover).not.toHaveBeenCalled();
      expect(f.runtime.isHumanControlled(f.conversationId)).toBe(false);
    } finally {
      f.runtime.close();
    }
  });

  it.each(['release', 'handback', 'expiry'] as const)('drops an in-flight private frame after %s', async (endLease) => {
    const f = createFixture();
    const actor = { actorKey: 'device:A', principalId: 'device', deviceName: 'A' };
    const start = vi.mocked(f.handle.startScreencast);
    try {
      const taken = await f.runtime.takeover(f.conversationId, actor);
      const finishPrivateCapture = start.mock.calls[0]![0];
      if (endLease === 'release') f.runtime.release(f.conversationId, actor.actorKey, taken.controlEpoch);
      else if (endLease === 'handback') f.runtime.handback(f.conversationId, actor.actorKey, taken.controlEpoch);
      else {
        const realNow = Date.now;
        const expiryClock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + MANAGED_BROWSER_CONTROL_LEASE_MS + 1);
        try { f.runtime.sweep(); } finally { expiryClock.mockRestore(); }
      }

      const otherFrame = f.runtime.waitForFrame(f.conversationId, 'device:B', 0, 2000);
      await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(2));
      finishPrivateCapture({ bytes: Uint8Array.of(1), width: 1280, height: 720, timestamp: Date.now() });
      f.emitFrame(2);
      const result = await otherFrame;
      expect(result.kind).toBe('frame');
      if (result.kind === 'frame') expect([...result.frame.bytes]).toEqual([0xff, 0xd8, 2, 0xff, 0xd9]);
    } finally {
      f.runtime.close();
    }
  });

  it('wakes waiting viewers immediately on screencast frame and enforces privacy pause during human takeover', async () => {
    const f = createFixture();
    try {
      const mobileActor = { actorKey: 'device-1:c1', principalId: 'device-1', deviceName: 'Pixel 9' };
      const pcActor = { actorKey: 'owner:c2', principalId: 'owner', deviceName: 'xopc' };

      const framePromise = f.runtime.waitForFrame(f.conversationId, pcActor.actorKey, 0, 2000);
      await Promise.resolve();
      f.emitFrame(1);
      const first = await framePromise;
      expect(first.kind).toBe('frame');
      if (first.kind === 'frame') expect(first.frame.seq).toBe(1);

      // PC starts waiting for the next frame while Mobile takes over.
      const pcWait = f.runtime.waitForFrame(f.conversationId, pcActor.actorKey, 1, 2000);
      const taken = await f.runtime.takeover(f.conversationId, mobileActor);
      expect(taken.ownControl).toBe(true);
      expect(taken.status).toBe('human');
      expect(taken.controlEpoch).toBe(1);
      expect(f.waitForIdle).toHaveBeenCalledWith(f.conversationId);
      expect(f.pinSession).toHaveBeenCalledWith(f.conversationId);
      expect(f.setHumanControlled).toHaveBeenCalledWith(f.conversationId, true);
      expect(f.suspendForTakeover).toHaveBeenCalledWith(f.conversationId, expect.objectContaining({
        browserSessionId: 'browser-sess-1', url: 'https://app.example.test/login',
      }));
      expect(f.suspendForTakeover.mock.invocationCallOrder[0]).toBeGreaterThan(f.waitForIdle.mock.invocationCallOrder[0]!);

      // Other viewer is immediately privacy-paused without receiving any frame.
      await expect(pcWait).resolves.toEqual({ kind: 'privacy_paused' });
      await expect(f.runtime.waitForFrame(f.conversationId, pcActor.actorKey, 1, 200)).resolves.toEqual({ kind: 'privacy_paused' });

      // Other device cannot take over while Mobile holds the lease.
      await expect(f.runtime.takeover(f.conversationId, pcActor)).rejects.toMatchObject({ code: 'BROWSER_CONTROL_BUSY' });

      // Mobile can dispatch ordered inputs; stale seq is rejected.
      await f.runtime.input(f.conversationId, mobileActor.actorKey, 1, 1, { kind: 'pointer', phase: 'click', x: 0.5, y: 0.5 });
      await f.runtime.input(f.conversationId, mobileActor.actorKey, 1, 2, { kind: 'text', text: 'user@example.test' });
      await expect(
        f.runtime.input(f.conversationId, mobileActor.actorKey, 1, 2, { kind: 'key', key: 'Enter' }),
      ).rejects.toMatchObject({ code: 'BROWSER_INPUT_SEQUENCE' });
      expect(f.dispatchInput).toHaveBeenCalledTimes(2);

      // Releasing on background keeps the session alive so Mobile can retake with epoch 2.
      f.runtime.release(f.conversationId, mobileActor.actorKey, 1);
      expect(f.setHumanControlled).toHaveBeenLastCalledWith(f.conversationId, false);
      const retaken = await f.runtime.takeover(f.conversationId, mobileActor);
      expect(retaken.controlEpoch).toBe(2);

      // Handback invalidates cached DOM refs and unpins.
      f.runtime.handback(f.conversationId, mobileActor.actorKey, 2);
      expect(f.invalidateRefs).toHaveBeenCalledOnce();
      expect(f.unpinSession).toHaveBeenCalledWith(f.conversationId);
    } finally {
      f.runtime.close();
    }
  });

  it('expires abandoned human control leases automatically without closing the browser', async () => {
    vi.useFakeTimers();
    const f = createFixture();
    try {
      const actor = { actorKey: 'device-1:c1', principalId: 'device-1', deviceName: 'Pixel 9' };
      const taken = await f.runtime.takeover(f.conversationId, actor);
      expect(f.runtime.isHumanControlled(f.conversationId)).toBe(true);

      vi.advanceTimersByTime(MANAGED_BROWSER_CONTROL_LEASE_MS + 100);
      f.runtime.sweep();
      expect(f.runtime.isHumanControlled(f.conversationId)).toBe(false);
      await expect(
        f.runtime.input(f.conversationId, actor.actorKey, taken.controlEpoch, 1, { kind: 'key', key: 'Enter' }),
      ).rejects.toMatchObject({ code: 'BROWSER_CONTROL_LOST' });
    } finally {
      f.runtime.close();
    }
  });

  it.each(['open', 'private', 'disconnected', 'stopped'] as const)(
    'overlaps publisher startup with capture and rechecks the cached frame on %s',
    async (state) => {
      const f = createFixture();
      const opening = Promise.withResolvers<ManagedWebRtcPublisherSession>();
      const publisher = {
        pushFrame: vi.fn(), setPrivacyPaused: vi.fn(), close: vi.fn(async () => {}),
        handleSignal: vi.fn(async () => {}), setQuality: vi.fn(), sendControl: vi.fn(),
      };
      f.handle.createWebRtcPublisher = () => opening.promise;
      const peer = {
        peerId: 'peer', isActive: vi.fn(() => true), send: vi.fn(),
        actor: { actorKey: 'A', principalId: 'A', deviceName: 'A' },
      };
      try {
        const opened = f.runtime.openWebRtcViewer(f.conversationId, 'req', peer);
        expect(f.handle.startScreencast).toHaveBeenCalledOnce();
        f.emitFrame(1);
        f.emitFrame(2);
        expect(publisher.pushFrame).not.toHaveBeenCalled();
        if (state === 'private') {
          await f.runtime.takeover(f.conversationId, { actorKey: 'B', principalId: 'B', deviceName: 'B' });
          await vi.waitFor(() => expect(f.handle.startScreencast).toHaveBeenCalledTimes(2));
          f.emitFrame(3);
        } else if (state === 'disconnected') {
          peer.isActive.mockReturnValue(false);
        } else if (state === 'stopped') {
          await f.runtime.stopTask(f.conversationId, 'A');
        }
        opening.resolve(publisher);
        expect(await opened).toBe(state === 'open' || state === 'private');
        if (state === 'open') {
          expect(publisher.pushFrame).toHaveBeenCalledOnce();
          expect(publisher.pushFrame.mock.calls[0]![0].bytes[2]).toBe(2);
        } else {
          expect(publisher.pushFrame).not.toHaveBeenCalled();
          if (state === 'private') expect(publisher.setPrivacyPaused).toHaveBeenCalledWith(true, 'B');
          else {
            expect(publisher.close).toHaveBeenCalledOnce();
            await vi.waitFor(() => expect(f.stopScreencast).toHaveBeenCalledOnce());
          }
        }
      } finally {
        f.runtime.close();
      }
    },
  );

  it('streams WebRTC frames, routes DataChannel control/viewport/focus/privacy, and supports stop_task', async () => {
    const f = createFixture();
    const sentToPeer: unknown[] = [];
    const controlToViewer: unknown[] = [];
    const pushedFrames: ManagedBrowserFrame[] = [];
    const setPrivacyPaused = vi.fn();
    const closePublisher = vi.fn().mockResolvedValue(undefined);
    let onControl: ((msg: any) => void) | undefined;
    let onFocus: ((focus: any) => void) | undefined;
    let viewport = { width: 390, height: 844, dpr: 2, preset: 'mobile' as const, version: 1 };
    const abortRun = vi.fn();

    const handle: ManagedBrowserLiveHandle = {
      ...f.handle,
      getViewport: () => viewport,
      setViewportPreset: vi.fn(async (preset) => {
        viewport = preset === 'desktop'
          ? { width: 1280, height: 720, dpr: 1, preset: 'desktop', version: viewport.version + 1 }
          : { width: 390, height: 844, dpr: 2, preset: 'mobile', version: viewport.version + 1 };
        return viewport;
      }),
      startFocusProbe: vi.fn(async (cb) => {
        onFocus = cb;
        return async () => {};
      }),
      createWebRtcPublisher: vi.fn(async (_ice, callbacks) => {
        onControl = callbacks.onControl;
        return {
          handleSignal: vi.fn().mockResolvedValue(undefined),
          pushFrame: (frame) => pushedFrames.push(frame),
          setQuality: vi.fn(),
          setPrivacyPaused,
          sendControl: (msg) => controlToViewer.push(msg),
          close: closePublisher,
        };
      }),
    };

    const rt = new ManagedBrowserLiveRuntime({
      isRunActive: () => true,
      waitForIdle: async () => {},
      pinSession: f.pinSession,
      unpinSession: f.unpinSession,
      setHumanControlled: f.setHumanControlled,
      resumeBrowserAssistance: f.resumeBrowserAssistance,
      abortRun,
      getActiveRunId: () => 'run-managed-1',
    });
    try {
      rt.setSource(f.conversationId, {
        browserSessionId: 'browser-sess-1',
        handle,
        url: 'https://app.example.test/login',
        title: 'Sign in',
      });
      const opened = await rt.openWebRtcViewer(f.conversationId, 'req-1', {
        peerId: 'conn-ios-1',
        actor: { actorKey: 'ios-1:c1', principalId: 'ios-1', deviceName: 'iPhone 17 Pro' },
        isActive: () => true,
        send: (msg) => sentToPeer.push(msg),
      });
      expect(opened).toBe(true);
      expect(sentToPeer).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'accepted', requestId: 'req-1', mode: 'managed', dataChannel: true }),
      ]));

      f.emitFrame(9);
      expect(pushedFrames.length).toBeGreaterThanOrEqual(1);

      // Takeover via DataChannel starts focus probe and returns status with ownControl=true.
      onControl?.({ type: 'takeover' });
      await new Promise((r) => setTimeout(r, 10));
      expect(rt.isHumanControlled(f.conversationId)).toBe(true);
      onFocus?.({ editable: true, inputType: 'password', autocomplete: 'current-password', rect: { x: 0.1, y: 0.4, width: 0.8, height: 0.06 } });
      expect(controlToViewer).toEqual(expect.arrayContaining([
        expect.objectContaining({ type: 'focus', focus: expect.objectContaining({ editable: true, inputType: 'password' }) }),
      ]));

      onControl?.({ type: 'handback' });
      onControl?.({ type: 'release', epoch: 0 });
      expect(rt.isHumanControlled(f.conversationId)).toBe(true);
      expect(controlToViewer).toContainEqual(expect.objectContaining({ code: 'BROWSER_CONTROL_LOST' }));

      // Switch viewport via DataChannel
      onControl?.({ type: 'viewport', preset: 'desktop' });
      await new Promise((r) => setTimeout(r, 10));
      expect(viewport.width).toBe(1280);

      // Stop task via DataChannel
      onControl?.({ type: 'stop_task' });
      await new Promise((r) => setTimeout(r, 10));
      expect(abortRun).toHaveBeenCalledWith(f.conversationId, 'run-managed-1');
      rt.closeWebRtcPeer('conn-ios-1');
      expect(closePublisher).toHaveBeenCalledOnce();
    } finally {
      rt.close();
      f.runtime.close();
    }
  });

  it('propagates live actionLabel updates and clears actionLabel when waiting for user', () => {
    const f = createFixture();
    try {
      f.runtime.setSource(f.conversationId, {
        browserSessionId: 'browser-sess-1',
        handle: f.handle,
        url: 'https://app.example.test/search',
        title: 'Search',
        actionLabel: 'Opening app.example.test',
      });
      expect(f.runtime.status(f.conversationId)?.actionLabel).toBe('Opening app.example.test');

      f.runtime.setActionLabel(f.conversationId, 'Clicking element');
      expect(f.runtime.status(f.conversationId)?.actionLabel).toBe('Clicking element');

      f.runtime.notifyNeedsUser(f.conversationId);
      expect(f.runtime.status(f.conversationId)?.actionLabel).toBeUndefined();
    } finally {
      f.runtime.close();
    }
  });
});
