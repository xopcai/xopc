import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cdpMocks = vi.hoisted(() => ({
  isControlPaused: vi.fn(),
  assertTabControl: vi.fn(),
  ensureFocusEmulation: vi.fn(),
  evaluate: vi.fn(),
  dispatchInput: vi.fn(),
  captureScreenshot: vi.fn(),
  sendCommand: vi.fn(),
}));

const sessionMocks = vi.hoisted(() => ({
  automationSessions: new Map<string, { id: string; tabIds: number[]; activeTabId: number | null }>(),
  addTabToAutomationGroup: vi.fn(),
  closeSession: vi.fn(),
  getActiveTabId: vi.fn(),
  getOrCreateAutomationWindow: vi.fn(),
  holdAutomationSession: vi.fn(),
  releaseAutomationSession: vi.fn(),
  resetWindowIdleTimer: vi.fn(),
  waitForTabLoad: vi.fn(),
}));

vi.mock('./cdp', () => cdpMocks);
vi.mock('./session-manager', () => sessionMocks);

describe('browser-ext live takeover', () => {
  let tabStore: Map<number, { id: number; windowId: number; url: string; title: string; active: boolean }>;

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    tabStore = new Map([
      [101, { id: 101, windowId: 7, url: 'https://kyfw.12306.cn/otn/resources/login.html', title: '12306 登录', active: true }],
      [102, { id: 102, windowId: 7, url: 'https://www.12306.cn/index/', title: '铁路12306', active: false }],
    ]);
    sessionMocks.automationSessions.clear();
    sessionMocks.automationSessions.set('sess-live', {
      id: 'sess-live',
      tabIds: [101, 102],
      activeTabId: 101,
    });
    cdpMocks.isControlPaused.mockResolvedValue(false);
    cdpMocks.captureScreenshot.mockResolvedValue('ZmFrZS1qcGVn');
    cdpMocks.sendCommand.mockImplementation(async (_tabId: number, method: string) => {
      if (method === 'Page.getLayoutMetrics') {
        return { cssVisualViewport: { clientWidth: 1280, clientHeight: 800 } };
      }
      return {};
    });
    cdpMocks.dispatchInput.mockResolvedValue(undefined);
    cdpMocks.ensureFocusEmulation.mockResolvedValue(undefined);
    cdpMocks.evaluate.mockResolvedValue({ filledUsername: true, filledPassword: true });
    sessionMocks.getOrCreateAutomationWindow.mockResolvedValue({
      windowId: 7,
      groupId: 1,
      tabIds: [101, 102],
      activeTabId: 101,
      idleTimer: null,
      idleDeadlineAt: Date.now() + 60_000,
      createdAt: Date.now(),
    });
    sessionMocks.addTabToAutomationGroup.mockResolvedValue(undefined);

    vi.stubGlobal('chrome', {
      tabs: {
        get: vi.fn(async (tabId: number) => {
          const tab = tabStore.get(tabId);
          if (!tab) throw new Error('Tab not found');
          return tab;
        }),
        update: vi.fn(async (tabId: number, props: { url?: string; active?: boolean }) => {
          const tab = tabStore.get(tabId);
          if (!tab) throw new Error('Tab not found');
          if (props.url) tab.url = props.url;
          if (props.active !== undefined) tab.active = props.active;
          return tab;
        }),
        create: vi.fn(async (props: { windowId: number; url: string; active: boolean }) => {
          const created = { id: 103, windowId: props.windowId, url: props.url, title: 'New Tab', active: props.active };
          tabStore.set(103, created);
          return created;
        }),
        remove: vi.fn(async (tabId: number) => {
          tabStore.delete(tabId);
        }),
        goBack: vi.fn().mockResolvedValue(undefined),
        goForward: vi.fn().mockResolvedValue(undefined),
        reload: vi.fn().mockResolvedValue(undefined),
      },
      windows: {
        update: vi.fn().mockResolvedValue({}),
      },
      storage: { session: { get: vi.fn().mockResolvedValue({}) } },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('captures JPEG frames with viewport metrics and session tab list', async () => {
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const response = await executeBrowserCommand({
      id: 'live-1',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'live_frame', sessionId: 'sess-live', quality: 65 },
      timeoutMs: 4_000,
      visualFallback: true,
    });

    expect(response.result.ok).toBe(true);
    if (response.result.ok) {
      expect(response.result.receipt.live?.frameBase64).toBe('ZmFrZS1qcGVn');
      expect(response.result.receipt.live?.width).toBe(1280);
      expect(response.result.receipt.live?.height).toBe(800);
      expect(response.result.receipt.live?.url).toBe('https://kyfw.12306.cn/otn/resources/login.html');
      expect(response.result.receipt.live?.activeTabId).toBe('101');
      expect(response.result.receipt.live?.tabs).toHaveLength(2);
    }
    expect(cdpMocks.captureScreenshot).toHaveBeenCalledWith(101, expect.objectContaining({
      format: 'jpeg',
      quality: 65,
      fromSurface: true,
    }));
    expect((cdpMocks.captureScreenshot.mock.calls[0]?.[1] as { clip?: unknown } | undefined)?.clip).toBeUndefined();
    expect(sessionMocks.holdAutomationSession).toHaveBeenCalledWith('sess-live');
    expect(sessionMocks.releaseAutomationSession).toHaveBeenCalledWith('sess-live');
  });

  it('downscales and re-encodes live_frame when the first capture exceeds the realtime WS frame budget', async () => {
    cdpMocks.captureScreenshot
      .mockResolvedValueOnce('x'.repeat(210 * 1024))
      .mockResolvedValueOnce('c21hbGwtanBlZw==');
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const response = await executeBrowserCommand({
      id: 'live-retry',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
      timeoutMs: 4_000,
      visualFallback: true,
    });

    expect(response.result.ok).toBe(true);
    if (response.result.ok) {
      expect(response.result.receipt.live?.frameBase64).toBe('c21hbGwtanBlZw==');
    }
    expect(cdpMocks.captureScreenshot).toHaveBeenCalledTimes(2);
    expect(cdpMocks.captureScreenshot).toHaveBeenNthCalledWith(2, 101, expect.objectContaining({
      format: 'jpeg',
      quality: 35,
    }));
  });

  it('dispatches pointer click, text, key, and scoped tab switches via CDP', async () => {
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const clickRes = await executeBrowserCommand({
      id: 'live-click',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'live_input',
        sessionId: 'sess-live',
        event: { kind: 'pointer', phase: 'click', x: 0.5, y: 0.25 },
      },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(clickRes.result.ok).toBe(true);
    expect(cdpMocks.dispatchInput).toHaveBeenCalledWith(
      101,
      'dispatchMouseEvent',
      expect.objectContaining({ type: 'mousePressed', x: 640, y: 200, button: 'left' }),
    );

    const textRes = await executeBrowserCommand({
      id: 'live-text',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'live_input',
        sessionId: 'sess-live',
        event: { kind: 'text', text: 'alice@example.com' },
      },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(textRes.result.ok).toBe(true);
    expect(cdpMocks.dispatchInput).toHaveBeenCalledWith(101, 'insertText', { text: 'alice@example.com' });

    const tabRes = await executeBrowserCommand({
      id: 'live-tab',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'live_input',
        sessionId: 'sess-live',
        event: { kind: 'tab', action: 'activate', tabId: '102' },
      },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(tabRes.result.ok).toBe(true);
    expect(sessionMocks.automationSessions.get('sess-live')?.activeTabId).toBe(102);
  });

  it('enforces exact origin matching for live_vault_fill', async () => {
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const rejected = await executeBrowserCommand({
      id: 'live-vault-bad',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'live_vault_fill',
        sessionId: 'sess-live',
        origin: 'https://evil.example.com',
        script: '(() => ({ filledUsername: true, filledPassword: true }))()',
        kind: 'credentials',
      },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(rejected.result.ok).toBe(false);
    expect(cdpMocks.evaluate).not.toHaveBeenCalled();

    const accepted = await executeBrowserCommand({
      id: 'live-vault-ok',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'live_vault_fill',
        sessionId: 'sess-live',
        origin: 'https://kyfw.12306.cn',
        script: '(() => ({ filledUsername: true, filledPassword: true }))()',
        kind: 'credentials',
      },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(accepted.result.ok).toBe(true);
    if (accepted.result.ok) {
      expect(accepted.result.receipt.live?.filledUsername).toBe(true);
      expect(accepted.result.receipt.live?.filledPassword).toBe(true);
    }
    expect(cdpMocks.evaluate).toHaveBeenCalledTimes(1);
  });

  it('switches mobile/desktop viewport emulation and focuses Chrome tab', async () => {
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const mobileRes = await executeBrowserCommand({
      id: 'live-vp-mobile',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'live_viewport', sessionId: 'sess-live', preset: 'mobile' },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(mobileRes.result.ok).toBe(true);
    expect(cdpMocks.sendCommand).toHaveBeenCalledWith(
      101,
      'Emulation.setDeviceMetricsOverride',
      expect.objectContaining({ width: 390, height: 844, mobile: true }),
    );

    const focusRes = await executeBrowserCommand({
      id: 'live-focus-tab',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'live_focus_tab', sessionId: 'sess-live' },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(focusRes.result.ok).toBe(true);
    expect((globalThis.chrome.windows.update as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith(7, { focused: true });
  });

  it('skips live_frame capture while clean screenshot capture temporarily suspends overlays', async () => {
    const { executeBrowserCommand } = await import('./controller');
    const { suspendLiveFrameCapture } = await import('./live-takeover');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const resume = suspendLiveFrameCapture('sess-live');
    try {
      const skipped = await executeBrowserCommand({
        id: 'live-suspended',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
        timeoutMs: 4_000,
        visualFallback: true,
      });
      expect(skipped.result.ok).toBe(true);
      if (skipped.result.ok) {
        expect(skipped.result.receipt.live?.frameBase64).toBeUndefined();
      }
      expect(cdpMocks.captureScreenshot).not.toHaveBeenCalled();
    } finally {
      resume();
    }

    const resumed = await executeBrowserCommand({
      id: 'live-resumed',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(resumed.result.ok).toBe(true);
    if (resumed.result.ok) {
      expect(resumed.result.receipt.live?.frameBase64).toBe('ZmFrZS1qcGVn');
    }
    expect(cdpMocks.captureScreenshot).toHaveBeenCalledTimes(1);
  });

  it('suppresses in-page DOM overlay while live_frame requests suppressOverlay and reports overlaySuppressed', async () => {
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    const frameRes = await executeBrowserCommand({
      id: 'live-suppress-1',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'live_frame', sessionId: 'sess-live', quality: 55, suppressOverlay: true },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(frameRes.result.ok).toBe(true);
    if (frameRes.result.ok) {
      expect(frameRes.result.receipt.live?.overlaySuppressed).toBe(true);
    }
    const clearCalls = cdpMocks.sendCommand.mock.calls.filter(
      ([, method, params]) => method === 'Runtime.evaluate' && String((params as { expression?: string })?.expression).includes('"phase":"idle"'),
    );
    expect(clearCalls).toHaveLength(1);

    cdpMocks.sendCommand.mockClear();
    const statusRes = await executeBrowserCommand({
      id: 'status-while-suppressed',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'set_status', sessionId: 'sess-live', phase: 'thinking', label: 'Thinking...' },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(statusRes.result.ok).toBe(true);
    const evalCalls = cdpMocks.sendCommand.mock.calls.filter(([, method]) => method === 'Runtime.evaluate');
    expect(evalCalls).toHaveLength(0);
  });

  it('enables focus emulation and skips redundant layout/tab queries during rapid text and pointer down input', async () => {
    const { executeBrowserCommand } = await import('./controller');
    const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

    await executeBrowserCommand({
      id: 'live-warm',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    cdpMocks.sendCommand.mockClear();
    cdpMocks.dispatchInput.mockClear();
    cdpMocks.ensureFocusEmulation.mockClear();

    const downRes = await executeBrowserCommand({
      id: 'live-down',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'live_input',
        sessionId: 'sess-live',
        event: { kind: 'pointer', phase: 'down', x: 0.5, y: 0.5, button: 'left' },
      },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(downRes.result.ok).toBe(true);
    expect(cdpMocks.ensureFocusEmulation).toHaveBeenCalledWith(101);
    expect(cdpMocks.dispatchInput.mock.calls.map((c) => (c[2] as { type?: string }).type)).toEqual(['mouseMoved', 'mousePressed']);
    expect(cdpMocks.sendCommand).not.toHaveBeenCalledWith(101, 'Page.getLayoutMetrics', expect.anything());

    const textRes = await executeBrowserCommand({
      id: 'live-text-fast',
      protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
      connectionId: 'conn-1',
      input: {
        action: 'live_input',
        sessionId: 'sess-live',
        event: { kind: 'text', text: '13800138000' },
      },
      timeoutMs: 4_000,
      visualFallback: true,
    });
    expect(textRes.result.ok).toBe(true);
    expect(cdpMocks.dispatchInput).toHaveBeenCalledWith(101, 'insertText', { text: '13800138000' });
    expect(cdpMocks.sendCommand).not.toHaveBeenCalledWith(101, 'Page.getLayoutMetrics', expect.anything());
  });

  it('uses zero-flicker Page.startScreencast frames when CDP event subscription is available and acks frames', async () => {
    const handlers = new Map<number, (method: string, params: unknown) => void>();
    (cdpMocks as Record<string, unknown>).onTabCdpEvent = vi.fn((tabId: number, handler: (method: string, params: unknown) => void) => {
      handlers.set(tabId, handler);
      return () => { handlers.delete(tabId); };
    });
    cdpMocks.sendCommand.mockImplementation(async (tabId: number, method: string) => {
      if (method === 'Page.getLayoutMetrics') {
        return { cssVisualViewport: { clientWidth: 1470, clientHeight: 920 } };
      }
      if (method === 'Page.startScreencast') {
        queueMicrotask(() => {
          handlers.get(tabId)?.('Page.screencastFrame', { data: 'c2NyZWVuY2FzdC1qcGVn', sessionId: 77 });
        });
      }
      return {};
    });

    try {
      const { executeBrowserCommand } = await import('./controller');
      const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

      const res = await executeBrowserCommand({
        id: 'live-sc-1',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
        timeoutMs: 4_000,
        visualFallback: true,
      });

      expect(res.result.ok).toBe(true);
      if (res.result.ok) {
        expect(res.result.receipt.live?.frameBase64).toBe('c2NyZWVuY2FzdC1qcGVn');
      }
      expect(cdpMocks.sendCommand).toHaveBeenCalledWith(101, 'Page.startScreencast', expect.objectContaining({
        format: 'jpeg',
        quality: 55,
        maxWidth: 1120,
      }));
      expect(cdpMocks.sendCommand).toHaveBeenCalledWith(101, 'Page.screencastFrameAck', { sessionId: 77 });
      expect(cdpMocks.captureScreenshot).not.toHaveBeenCalled();
    } finally {
      delete (cdpMocks as Record<string, unknown>).onTabCdpEvent;
    }
  });

  it('caches the initial static-page fallback frame so subsequent live_frame polls never repeat Page.captureScreenshot', async () => {
    vi.useFakeTimers();
    const handlers = new Map<number, (method: string, params: unknown) => void>();
    (cdpMocks as Record<string, unknown>).onTabCdpEvent = vi.fn((tabId: number, handler: (method: string, params: unknown) => void) => {
      handlers.set(tabId, handler);
      return () => { handlers.delete(tabId); };
    });
    cdpMocks.captureScreenshot.mockResolvedValue('c3RhdGljLWZyYW1l');

    try {
      const { executeBrowserCommand } = await import('./controller');
      const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

      const firstPromise = executeBrowserCommand({
        id: 'live-static-1',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
        timeoutMs: 4_000,
        visualFallback: true,
      });
      await vi.advanceTimersByTimeAsync(260);
      const first = await firstPromise;
      expect(first.result.ok).toBe(true);
      if (first.result.ok) {
        expect(first.result.receipt.live?.frameBase64).toBe('c3RhdGljLWZyYW1l');
      }
      expect(cdpMocks.captureScreenshot).toHaveBeenCalledTimes(1);

      const second = await executeBrowserCommand({
        id: 'live-static-2',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
        timeoutMs: 4_000,
        visualFallback: true,
      });
      expect(second.result.ok).toBe(true);
      if (second.result.ok) {
        expect(second.result.receipt.live?.frameBase64).toBe('c3RhdGljLWZyYW1l');
      }
      expect(cdpMocks.captureScreenshot).toHaveBeenCalledTimes(1);
    } finally {
      delete (cdpMocks as Record<string, unknown>).onTabCdpEvent;
      vi.useRealTimers();
    }
  });

  it('stops screencast and skips CDP capture when the user focuses Chrome or invokes live_focus_tab', async () => {
    const handlers = new Map<number, (method: string, params: unknown) => void>();
    (cdpMocks as Record<string, unknown>).onTabCdpEvent = vi.fn((tabId: number, handler: (method: string, params: unknown) => void) => {
      handlers.set(tabId, handler);
      return () => { handlers.delete(tabId); };
    });
    (cdpMocks as Record<string, unknown>).clearFocusEmulation = vi.fn().mockResolvedValue(undefined);
    let chromeWindowFocused = false;
    (chrome.windows as unknown as { get: ReturnType<typeof vi.fn> }).get = vi.fn(async () => ({
      id: 7,
      focused: chromeWindowFocused,
    }));
    cdpMocks.sendCommand.mockImplementation(async (tabId: number, method: string) => {
      if (method === 'Page.getLayoutMetrics') {
        return { cssVisualViewport: { clientWidth: 1280, clientHeight: 800 } };
      }
      if (method === 'Page.startScreencast') {
        queueMicrotask(() => {
          handlers.get(tabId)?.('Page.screencastFrame', { data: 'c2NyZWVuY2FzdC1qcGVn', sessionId: 88 });
        });
      }
      return {};
    });

    try {
      const { executeBrowserCommand } = await import('./controller');
      const { BROWSER_EXTENSION_PROTOCOL_VERSION } = await import('./protocol');

      const initial = await executeBrowserCommand({
        id: 'live-bg-1',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
        timeoutMs: 4_000,
        visualFallback: true,
      });
      expect(initial.result.ok).toBe(true);
      if (initial.result.ok) {
        expect(initial.result.receipt.live?.frameBase64).toBe('c2NyZWVuY2FzdC1qcGVn');
      }

      cdpMocks.sendCommand.mockClear();
      cdpMocks.captureScreenshot.mockClear();
      cdpMocks.evaluate.mockClear();

      // User jumps to Chrome via live_focus_tab.
      chromeWindowFocused = true;
      const focused = await executeBrowserCommand({
        id: 'live-jump-1',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_focus_tab', sessionId: 'sess-live' },
        timeoutMs: 4_000,
        visualFallback: true,
      });
      expect(focused.result.ok).toBe(true);
      expect(cdpMocks.sendCommand).toHaveBeenCalledWith(101, 'Page.stopScreencast', {});
      expect((cdpMocks as Record<string, unknown>).clearFocusEmulation).toHaveBeenCalledWith(101);

      cdpMocks.sendCommand.mockClear();
      const skippedFrame = await executeBrowserCommand({
        id: 'live-fg-frame',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_frame', sessionId: 'sess-live', quality: 55 },
        timeoutMs: 4_000,
        visualFallback: true,
      });
      expect(skippedFrame.result.ok).toBe(true);
      if (skippedFrame.result.ok) {
        expect(skippedFrame.result.receipt.live?.frameBase64).toBeUndefined();
      }
      expect(cdpMocks.sendCommand).not.toHaveBeenCalled();
      expect(cdpMocks.captureScreenshot).not.toHaveBeenCalled();

      const skippedFocus = await executeBrowserCommand({
        id: 'live-fg-focus',
        protocolVersion: BROWSER_EXTENSION_PROTOCOL_VERSION,
        connectionId: 'conn-1',
        input: { action: 'live_focus', sessionId: 'sess-live' },
        timeoutMs: 4_000,
        visualFallback: true,
      });
      expect(skippedFocus.result.ok).toBe(true);
      expect(cdpMocks.evaluate).not.toHaveBeenCalled();
    } finally {
      delete (cdpMocks as Record<string, unknown>).onTabCdpEvent;
      delete (cdpMocks as Record<string, unknown>).clearFocusEmulation;
    }
  });
});
