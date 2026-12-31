import { afterEach, describe, expect, it, vi } from 'vitest';

import { requireBrowserAssistance } from '../assistance.js';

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
  it.each(['release', 'expiry'])('protects filled forms across %s until explicit handback', async (endLease) => {
    const { runtime, conversationId, handle } = createFixture();
    const device = { actorKey: 'phone:old', principalId: 'phone', deviceId: 'phone', deviceName: 'Phone' };
    const other = { actorKey: 'owner:other', principalId: 'owner', deviceName: 'Desktop' };
    handle.fillTotpCode = async () => ({ filled: true });
    try {
      const { controlEpoch } = await runtime.takeover(conversationId, device);
      await runtime.fillVaultTotp(conversationId, device.actorKey, controlEpoch, 'https://app.example.test', '123456');
      if (endLease === 'release') runtime.release(conversationId, device.actorKey, controlEpoch);
      else {
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + MANAGED_BROWSER_CONTROL_LEASE_MS + 1);
        try { runtime.sweep(); } finally { clock.mockRestore(); }
      }
      expect(runtime.isHumanControlled(conversationId)).toBe(false);
      expect(runtime.status(conversationId)).toMatchObject({ privacyPaused: true, title: '', url: '' });
      expect(runtime.status(conversationId, 'phone:new', device.deviceId)).toMatchObject({ privacyPaused: false, ownControl: false });
      await expect(runtime.waitForFrame(conversationId, other.actorKey, 0)).resolves.toEqual({ kind: 'privacy_paused' });
      await expect(runtime.takeover(conversationId, other)).rejects.toMatchObject({ code: 'BROWSER_CONTROL_BUSY' });
      expect(() => runtime.handback(conversationId, other.actorKey)).toThrow(/device that filled/);
      const resumed = await runtime.takeover(conversationId, { ...device, actorKey: 'phone:new' });
      expect(resumed.controlEpoch).toBeGreaterThan(controlEpoch);
      runtime.handback(conversationId, 'phone:new', resumed.controlEpoch);
      expect(runtime.status(conversationId, other.actorKey)?.privacyPaused).toBe(false);
    } finally {
      runtime.close();
    }
  });

  it('keeps a WebRTC observer paused when a vault driver fails after release', async () => {
    const f = createFixture();
    const { runtime, conversationId, handle } = f;
    const actor = { actorKey: 'phone:A', principalId: 'phone', deviceName: 'Phone' };
    const observer = { actorKey: 'owner:B', principalId: 'owner', deviceName: 'Desktop' };
    const publisher = {
      pushFrame: vi.fn(), setPrivacyPaused: vi.fn(), close: vi.fn(async () => {}),
      handleSignal: vi.fn(async () => {}), setQuality: vi.fn(), sendControl: vi.fn(),
    };
    handle.createWebRtcPublisher = async () => publisher;
    const started = Promise.withResolvers<void>();
    const driver = Promise.withResolvers<{ filled: boolean }>();
    handle.fillTotpCode = () => { started.resolve(); return driver.promise; };
    try {
      await runtime.openWebRtcViewer(conversationId, 'viewer', {
        actor: observer, peerId: 'desktop', isActive: () => true, send: vi.fn(),
      });
      const { controlEpoch } = await runtime.takeover(conversationId, actor);
      const filling = runtime.fillVaultTotp(conversationId, actor.actorKey, controlEpoch, 'https://app.example.test', '123456');
      await started.promise;
      runtime.release(conversationId, actor.actorKey, controlEpoch);
      driver.reject(new Error('Page detached'));
      await expect(filling).rejects.toThrow('Page detached');
      const pairedFrame = runtime.waitForFrame(conversationId, actor.actorKey, 0);
      const interval = setInterval(() => f.emitFrame(3), 10);
      try {
        await expect(pairedFrame).resolves.toMatchObject({ kind: 'frame' });
      } finally {
        clearInterval(interval);
      }
      expect(publisher.pushFrame).not.toHaveBeenCalled();
      expect(publisher.setPrivacyPaused).toHaveBeenLastCalledWith(true, 'Phone');
      const resumed = await runtime.takeover(conversationId, actor);
      runtime.handback(conversationId, actor.actorKey, resumed.controlEpoch);
      expect(publisher.setPrivacyPaused).toHaveBeenLastCalledWith(false);
    } finally {
      runtime.close();
    }
  });

  it('keeps control until a pending vault fill has finished', async () => {
    const f = createFixture();
    const actor = { actorKey: 'device:A', principalId: 'device', deviceName: 'A' };
    const deferred = Promise.withResolvers<{ filled: boolean }>();
    f.handle.fillTotpCode = () => deferred.promise;
    try {
      const { controlEpoch } = await f.runtime.takeover(f.conversationId, actor);
      const filling = f.runtime.fillVaultTotp(f.conversationId, actor.actorKey, controlEpoch, 'https://app.example.test', '123456');
      const handback = () => f.runtime.handback(f.conversationId, actor.actorKey, controlEpoch, f.handle.sessionId);
      expect(handback).toThrow(expect.objectContaining({ code: 'BROWSER_CONTROL_BUSY' }));
      deferred.resolve({ filled: true });
      await expect(filling).resolves.toMatchObject({ filled: true });
      expect(handback().ownControl).toBe(false);
    } finally {
      f.runtime.close();
    }
  });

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

  it('unpins unattended open assistance waits past pinDeadlineAt, supports background grace, and detects barrier resolution', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } = await import('../../storage/sqlite/connection.js');
    const { createConversation } = await import('../../storage/sqlite/conversation-repository.js');
    const dir = mkdtempSync(join(tmpdir(), 'xopc-managed-live-pin-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase(join(dir, 'test.db'));
    const conv = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'pin-ttl-test' });
    const f = createFixture();
    let currentUrl = 'https://portal.example.test/login';
    const handle: ManagedBrowserLiveHandle = {
      ...f.handle,
      getUrl: () => currentUrl,
    };
    try {
      f.runtime.setSource(conv.key, {
        browserSessionId: 'browser-sess-1',
        handle,
        url: currentUrl,
        title: 'Sign in',
      });
      const wait = requireBrowserAssistance(conv.key, 'run-pin-1', 'tc-pin-1', {
        browserSessionId: 'browser-sess-1',
        category: 'login',
        reason: 'Please sign in',
        url: currentUrl,
        title: 'Sign in',
      });
      expect(f.runtime.isSessionPinned(conv.key)).toBe(true);

      // Takeover + pauseForBackgroundGrace extends lease beyond default 10s
      const taken = await f.runtime.takeover(conv.key, {
        actorKey: 'ios:c1',
        principalId: 'ios',
        deviceName: 'iPhone',
      }, 'browser-sess-1', wait.id);
      const graced = f.runtime.pauseForBackgroundGrace(conv.key, 'ios:c1', taken.controlEpoch, 60_000);
      expect(graced.ownControl).toBe(true);
      expect(graced.looksResolved).toBeUndefined();

      // Navigating off /login to /dashboard surfaces looksResolved=true
      currentUrl = 'https://portal.example.test/dashboard';
      const resolved = f.runtime.heartbeat(conv.key, 'ios:c1', taken.controlEpoch);
      expect(resolved.looksResolved).toBe(true);

      // Release control and fast-forward past pinDeadlineAt -> no longer pins Cloud Cell quiesce
      f.runtime.release(conv.key, 'ios:c1', taken.controlEpoch);
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue((wait.pinDeadlineAt ?? Date.now()) + 1_000);
      try {
        expect(f.runtime.isSessionPinned(conv.key)).toBe(false);
        expect(f.runtime.getPinnedSessionCount()).toBe(0);
      } finally {
        nowSpy.mockRestore();
      }
    } finally {
      f.runtime.close();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('engages markProtectedValues on takeover vault credential and TOTP fills', async () => {
    const f = createFixture();
    const markProtectedValues = vi.fn();
    const fillCredentials = vi.fn(async () => ({ filledUsername: true, filledPassword: true }));
    const fillTotpCode = vi.fn(async () => ({ filled: true }));
    const handle: ManagedBrowserLiveHandle = {
      ...f.handle,
      getUrl: () => 'https://portal.example.test/login',
      fillCredentials,
      fillTotpCode,
    };
    const rt = new ManagedBrowserLiveRuntime({
      isRunActive: () => true,
      waitForIdle: async () => {},
      pinSession: f.pinSession,
      unpinSession: f.unpinSession,
      setHumanControlled: f.setHumanControlled,
      markProtectedValues,
      resumeBrowserAssistance: f.resumeBrowserAssistance,
    });
    try {
      rt.setSource('conv-prot', {
        browserSessionId: 'browser-sess-prot',
        handle,
        url: 'https://portal.example.test/login',
        title: 'Sign in',
      });
      const lease = await rt.takeover('conv-prot', { actorKey: 'owner:c1', principalId: 'owner', deviceName: 'Desktop' }, 'browser-sess-prot');
      await rt.fillVaultCredentials('conv-prot', 'owner:c1', lease.controlEpoch, 'https://portal.example.test', {
        username: 'alice@example.com',
        password: 'SuperSecretPassword!',
      });
      expect(markProtectedValues).toHaveBeenCalledWith('conv-prot', ['SuperSecretPassword!', 'alice@example.com']);

      await rt.fillVaultTotp('conv-prot', 'owner:c1', lease.controlEpoch, 'https://portal.example.test', '654321');
      expect(markProtectedValues).toHaveBeenCalledWith('conv-prot', ['654321']);
    } finally {
      rt.close();
      f.runtime.close();
    }
  });

  it('unpins idle open takeover past pinDeadlineAt and broadcasts expired on hard-expiry sweep', async () => {
    const { mkdtempSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } = await import('../../storage/sqlite/connection.js');
    const { createConversation } = await import('../../storage/sqlite/conversation-repository.js');
    const dir = mkdtempSync(join(tmpdir(), 'xopc-managed-sweep-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase(join(dir, 'test.db'));
    const conv = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'sweep-test' });
    const f = createFixture();
    const onTakeoverChanged = vi.fn();
    const rt = new ManagedBrowserLiveRuntime({
      isRunActive: () => false,
      waitForIdle: async () => {},
      pinSession: f.pinSession,
      unpinSession: f.unpinSession,
      setHumanControlled: f.setHumanControlled,
      resumeBrowserAssistance: f.resumeBrowserAssistance,
      onTakeoverChanged,
    });
    try {
      rt.setSource(conv.key, {
        browserSessionId: 'browser-sess-sweep',
        handle: f.handle,
        url: 'https://console.example.test/form',
        title: 'Console',
      });
      const wait = requireBrowserAssistance(conv.key, 'run-sweep', 'tc-sweep', {
        browserSessionId: 'browser-sess-sweep',
        category: 'confirmation',
        reason: 'Confirm rule deletion',
        url: 'https://console.example.test/form',
      }, false);

      // Before pinDeadlineAt: stays pinned, no unpinSession call.
      rt.sweep((wait.pinDeadlineAt ?? Date.now()) - 1_000, { forceHardExpirySweep: true });
      expect(f.unpinSession).not.toHaveBeenCalled();

      // Past pinDeadlineAt with no controlOwner/viewer: unpins once to avoid pinned browser leak.
      const afterPin = (wait.pinDeadlineAt ?? Date.now()) + 1_000;
      rt.sweep(afterPin);
      rt.sweep(afterPin + 1_000);
      expect(f.unpinSession).toHaveBeenCalledTimes(1);
      expect(f.unpinSession).toHaveBeenCalledWith(conv.key);
      expect(onTakeoverChanged).not.toHaveBeenCalled();

      // Past hardExpiresAt: expires the wait, broadcasts phase='expired' once, and clears idle live entry.
      const afterHard = (wait.hardExpiresAt ?? (wait.createdAt + 2 * 60 * 60_000)) + 1_000;
      rt.sweep(afterHard, { forceHardExpirySweep: true });
      rt.sweep(afterHard + 1_000, { forceHardExpirySweep: true });
      const convCalls = onTakeoverChanged.mock.calls.filter(([cid]) => cid === conv.key);
      expect(convCalls).toHaveLength(1);
      expect(convCalls[0]?.[1]).toMatchObject({
        assistanceId: wait.id,
        phase: 'expired',
      });
      expect(rt.available(conv.key)).toBe(false);
    } finally {
      rt.close();
      f.runtime.close();
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('clears dead live source and returns unavailable / 404 BROWSER_SESSION_CLOSED instead of 500 when underlying Playwright page is destroyed', async () => {
    const f = createFixture();
    const actor = { actorKey: 'android:c1', principalId: 'android', deviceName: 'Android' };
    try {
      vi.mocked(f.handle.startScreencast).mockRejectedValueOnce(
        new Error('browserContext.newCDPSession: page: no object with guid page@144616135ccc94895efb115cc656a953'),
      );
      const frame = await f.runtime.waitForFrame(f.conversationId, actor.actorKey, 0, 500);
      expect(frame).toEqual({ kind: 'unavailable' });
      expect(f.runtime.available(f.conversationId)).toBe(false);

      // Re-register a source and verify input & viewport also clean up dead pages with 404 BROWSER_SESSION_CLOSED.
      f.runtime.setSource(f.conversationId, {
        browserSessionId: 'browser-sess-2',
        handle: f.handle,
        url: 'https://kyfw.12306.cn/otn/resources/login.html',
        title: '12306',
      });
      const taken = await f.runtime.takeover(f.conversationId, actor);
      f.dispatchInput.mockRejectedValueOnce(
        new Error('page.mouse.click: Target page, context or browser has been closed'),
      );
      await expect(
        f.runtime.input(f.conversationId, actor.actorKey, taken.controlEpoch, 1, {
          kind: 'pointer',
          phase: 'click',
          x: 0.5,
          y: 0.5,
        }),
      ).rejects.toMatchObject({ code: 'BROWSER_SESSION_CLOSED', status: 404 });
      expect(f.runtime.available(f.conversationId)).toBe(false);
    } finally {
      f.runtime.close();
    }
  });

  it('does not clear a newer live source when an older replaced source fails asynchronously with a dead-page error', async () => {
    const f = createFixture();
    const actor = { actorKey: 'android:c1', principalId: 'android', deviceName: 'Android' };
    const oldScreencast = Promise.withResolvers<() => Promise<void>>();
    vi.mocked(f.handle.startScreencast).mockReturnValueOnce(oldScreencast.promise);
    try {
      const stalePoll = f.runtime.waitForFrame(f.conversationId, actor.actorKey, 0, 1_000);
      await Promise.resolve();

      // Replace with a fresh live source while old startScreencast is still in flight.
      const freshHandle: ManagedBrowserLiveHandle = {
        sessionId: 'browser-sess-fresh',
        getViewport: () => ({ width: 1280, height: 720, version: 1 }),
        getUrl: () => 'https://kyfw.12306.cn/otn/resources/login.html',
        getTitle: async () => '12306',
        startScreencast: vi.fn(async () => async () => {}),
        dispatchInput: vi.fn(async () => {}),
        invalidateRefs: vi.fn(),
      };
      f.runtime.setSource(f.conversationId, {
        browserSessionId: 'browser-sess-fresh',
        handle: freshHandle,
        url: 'https://kyfw.12306.cn/otn/resources/login.html',
        title: '12306',
      });

      oldScreencast.reject(new Error('browserContext.newCDPSession: page: no object with guid page@stale'));
      await expect(stalePoll).resolves.toEqual({ kind: 'unavailable' });

      // The fresh session must still be alive and untouched.
      expect(f.runtime.available(f.conversationId)).toBe(true);
      expect(f.runtime.status(f.conversationId, actor.actorKey)?.browserSessionId).toBe('browser-sess-fresh');
    } finally {
      f.runtime.close();
    }
  });
});
