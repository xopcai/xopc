import { afterEach, expect, it, vi } from 'vitest';

import { installBrowserPreview } from './browser-preview';

const { sessions, captureScreenshot } = vi.hoisted(() => ({
  sessions: new Map(),
  captureScreenshot: vi.fn().mockResolvedValue('jpeg'),
}));
vi.mock('./session-manager', () => ({ automationSessions: sessions }));
vi.mock('./sidepanel/auth', () => ({ gatewayFetch: vi.fn() }));
vi.mock('./cdp', () => ({ captureScreenshot }));

const request = { type: 'requested' as const, conversationId: 'conversation', requestId: 'first',
  browserSessionId: 'session', tabId: 1, origin: 'https://example.org', viewer: 'Web' };

afterEach(() => {
  sessions.clear();
  captureScreenshot.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setupChrome(init = true) {
  const onClicked = vi.fn();
  const onConnect = vi.fn();
  const onRemoved = vi.fn();
  const onUpdated = vi.fn();
  const open = vi.fn().mockResolvedValue(undefined);
  const executeScript = vi.fn(async (options: { args?: unknown[] }) =>
    [{ documentId: 'document', result: options.args ? init : request.origin }]);
  vi.stubGlobal('chrome', {
    action: { onClicked: { addListener: onClicked }, setTitle: vi.fn().mockResolvedValue(undefined),
      setBadgeText: vi.fn().mockResolvedValue(undefined) },
    i18n: { getUILanguage: () => 'en', getMessage: () => 'xopc' },
    sidePanel: { open },
    runtime: { id: 'extension', onConnect: { addListener: onConnect } },
    scripting: { executeScript },
    tabs: { onRemoved: { addListener: onRemoved }, onUpdated: { addListener: onUpdated } },
  });
  sessions.set('session', { activeTabId: 1, tabIds: [1] });
  const send = vi.fn();
  const preview = installBrowserPreview(send)!;

  function connect(requestId = 'first', postMessage = vi.fn()) {
    const disconnect = vi.fn();
    const onMessage = vi.fn();
    onConnect.mock.calls[0]![0]({
      name: `browser-preview:${requestId}`, sender: { id: 'extension', tab: { id: 1 }, frameId: 0, documentId: 'document', url: request.origin },
      disconnect, postMessage, onDisconnect: { addListener: vi.fn(), removeListener: vi.fn() }, onMessage: { addListener: onMessage },
    });
    return { disconnect, postMessage, ready: () => onMessage.mock.calls[0]![0]({ type: 'ready' }) };
  }

  return { onClicked, onRemoved, onUpdated, open, executeScript, send, preview, connect };
}

it('automatically captures the requested task tab and can stop a single viewer', async () => {
  vi.useFakeTimers();
  const { onClicked, open, executeScript, send, preview, connect } = setupChrome();
  preview.receive(request);
  await vi.advanceTimersByTimeAsync(0);
  expect(executeScript).toHaveBeenCalledWith(expect.objectContaining({
    target: { tabId: 1, documentIds: ['document'] }, args: expect.arrayContaining(['first', request.origin]),
  }));
  const publisher = connect();
  publisher.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(captureScreenshot).toHaveBeenCalledWith(1, { format: 'jpeg', quality: 60 });
  expect(publisher.postMessage).toHaveBeenCalledWith({ type: 'frame', jpeg: 'jpeg' });
  expect(send).toHaveBeenCalledWith({ type: 'accept', requestId: 'first' });

  preview.receive({ ...request, requestId: 'second', viewer: 'Android' });
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledWith({ type: 'accept', requestId: 'second' });
  expect(preview.status()?.sharing).toBe(true);
  onClicked.mock.calls[0]![0]({ id: 1 });
  expect(open).toHaveBeenCalledWith({ tabId: 1 });

  preview.stop('second');
  expect(publisher.disconnect).not.toHaveBeenCalled();
  expect(preview.status()?.viewers).toEqual([{ requestId: 'first', viewer: 'Web', active: true }]);
  preview.stop();
  expect(publisher.disconnect).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith({ type: 'close', requestId: 'first' });
  await vi.advanceTimersByTimeAsync(500);
  expect(captureScreenshot).toHaveBeenCalledOnce();
});

it('clears capture when the document rejects startup or the publisher never becomes ready', async () => {
  vi.useFakeTimers();
  const { executeScript, send, preview } = setupChrome(false);
  preview.receive(request);
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledWith({ type: 'close', requestId: 'first' });
  expect(preview.status()).toBeUndefined();

  executeScript.mockImplementation(async (options: { args?: unknown[] }) =>
    [{ documentId: 'document', result: options.args ? true : request.origin }]);
  preview.receive({ ...request, requestId: 'second' });
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).toHaveBeenCalledWith({ type: 'close', requestId: 'second' });
  expect(preview.status()).toBeUndefined();
});

it('closes on cross-origin navigation and never previews a tab outside the task', async () => {
  vi.useFakeTimers();
  const { onUpdated, onRemoved, executeScript, send, preview } = setupChrome();
  preview.receive({ ...request, requestId: 'different', tabId: 2 });
  expect(send).toHaveBeenCalledWith({ type: 'close', requestId: 'different' });
  expect(executeScript).not.toHaveBeenCalled();
  preview.receive(request);
  await vi.advanceTimersByTimeAsync(0);
  onUpdated.mock.calls[0]![0](1, { url: 'https://other.test/page' });
  expect(send).toHaveBeenCalledWith({ type: 'close', requestId: 'first' });

  preview.receive({ ...request, requestId: 'second' });
  await vi.advanceTimersByTimeAsync(0);
  onRemoved.mock.calls[0]![0](1);
  expect(send).toHaveBeenCalledWith({ type: 'close', requestId: 'second' });
  expect(preview.status()).toBeUndefined();
});

it('skips screenshot capture while the previewed Chrome tab is focused in the foreground window', async () => {
  vi.useFakeTimers();
  const { preview, connect } = setupChrome();
  let focused = true;
  (chrome.tabs as unknown as { get: ReturnType<typeof vi.fn> }).get = vi.fn(async () => ({
    id: 1,
    active: true,
    windowId: 7,
  }));
  (chrome as unknown as { windows: { get: ReturnType<typeof vi.fn> } }).windows = {
    get: vi.fn(async () => ({ id: 7, focused })),
  };

  preview.receive(request);
  await vi.advanceTimersByTimeAsync(0);
  const publisher = connect();
  publisher.ready();
  await vi.advanceTimersByTimeAsync(0);
  expect(captureScreenshot).not.toHaveBeenCalled();

  focused = false;
  await vi.advanceTimersByTimeAsync(250);
  expect(captureScreenshot).toHaveBeenCalledOnce();
  preview.stop();
});
