import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let detached: (source: { tabId?: number }, reason: string) => void;
let cdpEvent: (source: { tabId?: number }, method: string, params?: unknown) => void;
let values: Record<string, unknown>;
const attach = vi.fn();
const detachMock = vi.fn();
beforeEach(() => {
  vi.resetModules(); values = {}; attach.mockReset(); attach.mockResolvedValue(undefined);
  detachMock.mockReset(); detachMock.mockResolvedValue(undefined);
  vi.stubGlobal('chrome', {
    storage: Object.fromEntries(['local', 'session'].map(area => [area, {
      get: vi.fn(async () => values), set: vi.fn(async input => Object.assign(values, input)),
      remove: vi.fn(async key => { delete values[key]; }),
    }])),
    tabs: { get: vi.fn(async () => ({ url: 'https://example.com' })) },
    debugger: {
      attach,
      detach: detachMock,
      sendCommand: vi.fn().mockResolvedValue({}),
      onDetach: { addListener: vi.fn(listener => { detached = listener; }) },
      onEvent: { addListener: vi.fn(listener => { cdpEvent = listener; }) },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());
it('persists a user stop across module restart and new tabs until explicit resumption', async () => {
  let cdp = await import('./cdp');
  await cdp.ensureAttached(1); expect(attach).toHaveBeenCalledOnce();
  await cdp.pauseControl();
  await expect(cdp.ensureAttached(1)).rejects.toThrow('BROWSER_CONTROL_REVOKED');
  await expect(cdp.ensureAttached(2)).rejects.toThrow('BROWSER_CONTROL_REVOKED');
  vi.resetModules(); cdp = await import('./cdp');
  expect(await cdp.isControlPaused()).toBe(true);
  await expect(cdp.ensureAttached(2)).rejects.toThrow('BROWSER_CONTROL_REVOKED');
  expect(attach).toHaveBeenCalledOnce();
  await cdp.resumeControl(); await cdp.ensureAttached(2);
  expect(attach).toHaveBeenCalledTimes(2);
});
it('scopes native cancellation to the affected tab across worker restarts', async () => {
  let cdp = await import('./cdp');
  await cdp.ensureAttached(1);
  detached({ tabId: 1 }, 'canceled_by_user');
  await expect(cdp.ensureAttached(1)).rejects.toThrow('BROWSER_CONTROL_REVOKED');
  await cdp.ensureAttached(2);
  vi.resetModules(); cdp = await import('./cdp');
  expect(await cdp.isControlPaused()).toBe(false);
  await expect(cdp.ensureAttached(1)).rejects.toThrow('BROWSER_CONTROL_REVOKED');
  await cdp.resumeTabControl(1);
  await cdp.ensureAttached(1);
});
it('does not treat a closed tab as a user permission refusal', async () => {
  const cdp = await import('./cdp'); await cdp.ensureAttached(1);
  detached({ tabId: 1 }, 'target_closed');
  expect(await cdp.isControlPaused()).toBe(false);
  await cdp.ensureAttached(2); expect(attach).toHaveBeenCalledTimes(2);
});
it('pauses tab control immediately when in-page Stop overlay binding fires', async () => {
  const cdp = await import('./cdp');
  await cdp.ensureAttached(7);
  cdpEvent({ tabId: 7 }, 'Runtime.bindingCalled', { name: '__xopcAgentOverlayStop', payload: '{"reason":"user_stop"}' });
  await vi.waitFor(async () => {
    expect(await cdp.isTabControlPaused(7)).toBe(true);
  });
  expect(detachMock).toHaveBeenCalledWith({ tabId: 7 });
});
it('auto-detaches debugger after idle timeout to dismiss Chrome yellow banner', async () => {
  vi.useFakeTimers();
  try {
    const cdp = await import('./cdp');
    await cdp.ensureAttached(9);
    cdp.scheduleIdleDetach(9, 1_000);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(detachMock).toHaveBeenCalledWith({ tabId: 9 });
  } finally {
    vi.useRealTimers();
  }
});
it('enables focus emulation once per attached tab and avoids redundant ping evaluations on fast-path sendCommand', async () => {
  const cdp = await import('./cdp');
  const sendMock = chrome.debugger.sendCommand as ReturnType<typeof vi.fn>;
  await cdp.ensureAttached(11);
  sendMock.mockClear();

  await cdp.ensureFocusEmulation(11);
  await cdp.ensureFocusEmulation(11);
  await cdp.dispatchInput(11, 'insertText', { text: 'hello' });

  const methods = sendMock.mock.calls.map((call) => call[1]);
  expect(methods).toEqual(['Emulation.setFocusEmulationEnabled', 'Input.insertText']);

  detached({ tabId: 11 }, 'target_closed');
  await cdp.ensureAttached(11);
  sendMock.mockClear();
  await cdp.ensureFocusEmulation(11);
  expect(sendMock).toHaveBeenCalledWith({ tabId: 11 }, 'Emulation.setFocusEmulationEnabled', { enabled: true });
});
it('deduplicates concurrent ensureAttached calls and refreshes pre-enabled Runtime once', async () => {
  const cdp = await import('./cdp');
  const sendMock = chrome.debugger.sendCommand as ReturnType<typeof vi.fn>;
  let releaseAttach!: () => void;
  attach.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseAttach = resolve; }));

  const p1 = cdp.ensureAttached(21);
  const p2 = cdp.ensureAttached(21);
  const p3 = cdp.ensureAttached(21);
  await vi.waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
  releaseAttach();
  await Promise.all([p1, p2, p3]);
  expect(attach).toHaveBeenCalledTimes(1);

  sendMock.mockClear();
  expect(await cdp.refreshPreEnabledRuntime(21)).toBe(true);
  expect(sendMock.mock.calls.map((c) => c[1])).toEqual(['Runtime.disable', 'Runtime.enable', 'Runtime.addBinding']);
  // Subsequent Runtime.enable calls should not re-cycle.
  expect(await cdp.refreshPreEnabledRuntime(21)).toBe(false);
});
