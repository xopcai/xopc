// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BrowserActivityCard } from '@/features/chat/messages/browser-activity-card';

import { ChatFloatingBrowserBar } from '../chat-floating-browser-bar';
import { useLiveBrowserCardRegistry } from '../live-browser-card-registry';
import type { BrowserPreviewStatus } from '../managed-browser-control';

const preview = vi.hoisted(() => ({
  data: undefined as BrowserPreviewStatus | undefined,
  mutate: vi.fn(async () => {}),
  openBrowserActivity: vi.fn(),
  stopManagedBrowserTask: vi.fn(async () => {}),
}));

vi.mock('../managed-browser-control', async (importOriginal) => ({
  ...await importOriginal<typeof import('../managed-browser-control')>(),
  useBrowserPreviewStatus: () => ({ data: preview.data, mutate: preview.mutate }),
  openBrowserActivity: preview.openBrowserActivity,
  stopManagedBrowserTask: preview.stopManagedBrowserTask,
}));

function mockRect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 400,
    width: 400,
    height,
    toJSON: () => ({}),
  };
}

describe('BrowserActivityCard streamlined controls and ChatFloatingBrowserBar', () => {
  beforeEach(() => {
    preview.data = undefined;
    preview.mutate.mockClear();
    preview.openBrowserActivity.mockClear();
    preview.stopManagedBrowserTask.mockClear();
    useLiveBrowserCardRegistry.setState({ cards: {} });
  });

  it('places Stop task in the header, removes collapse toggle, and omits duplicate footer buttons while running', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const container = document.createElement('div');
    const root = createRoot(container);

    preview.data = {
      available: true,
      mode: 'managed',
      status: 'running',
      runId: 'run-1',
      browserSessionId: 'session-1',
      url: 'https://demo.example.org/demo',
      actionLabel: 'Reading page',
    };

    try {
      await act(async () => root.render(
        <MemoryRouter>
          <BrowserActivityCard conversationId="conv-1" runId="run-1" streaming readonly={false} />
        </MemoryRouter>,
      ));

      const section = container.querySelector<HTMLElement>('[data-browser-activity]');
      expect(section).not.toBeNull();
      expect(section?.dataset.browserActivityLive).toBe('true');

      // No collapse/expand toggle
      expect(container.querySelector('button[aria-expanded]')).toBeNull();

      // Streamlined card layout: Stop in header + clickable live preview (no redundant bottom Open tab button or Browser steps clutter)
      const buttons = Array.from(container.querySelectorAll('button'));
      expect(buttons.some((btn) => /接管浏览器|Take control/.test(btn.textContent ?? ''))).toBe(false);
      expect(buttons.some((btn) => /打开标签页|Open tab/.test(btn.textContent ?? ''))).toBe(false);
      expect(buttons.some((btn) => /停止|Stop/.test(btn.textContent ?? ''))).toBe(true);
      expect(container.querySelector('details')).toBeNull();

      // Clicking the live viewport directly opens the browser
      const viewportButton = buttons.find((btn) => /查看页面|View page|打开标签页|Open tab/.test(btn.getAttribute('aria-label') ?? ''));
      expect(viewportButton).toBeDefined();
      await act(async () => { viewportButton?.click(); });
      expect(preview.openBrowserActivity).toHaveBeenCalledWith('conv-1', preview.data, false);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('shows the floating top bar only when an active browser card scrolls out of the viewport or unmounts', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    let viewportEl: HTMLDivElement | null = null;
    function Harness({ mountCard }: { mountCard: boolean }) {
      const scrollRef = useRef<HTMLDivElement>(null);
      return (
        <MemoryRouter>
          <div className="relative">
            <ChatFloatingBrowserBar conversationId="conv-1" scrollRef={scrollRef} live />
            <div ref={(el) => {
              scrollRef.current = el;
              viewportEl = el;
            }}>
              {mountCard ? (
                <BrowserActivityCard conversationId="conv-1" runId="run-1" streaming readonly={false} />
              ) : null}
            </div>
          </div>
        </MemoryRouter>
      );
    }

    preview.data = {
      available: true,
      mode: 'managed',
      status: 'running',
      runId: 'run-1',
      browserSessionId: 'session-1',
      url: 'https://demo.example.org/demo',
      actionLabel: 'Reading page',
    };

    let cardTop = 100;
    try {
      await act(async () => root.render(<Harness mountCard />));
      const cardEl = container.querySelector<HTMLElement>('[data-browser-activity]')!;
      expect(viewportEl).not.toBeNull();
      vi.spyOn(viewportEl!, 'getBoundingClientRect').mockImplementation(() => mockRect(0, 600));
      vi.spyOn(cardEl, 'getBoundingClientRect').mockImplementation(() => mockRect(cardTop, 220));

      // Card is visible inside viewport -> floating bar hidden
      await act(async () => { viewportEl!.dispatchEvent(new Event('scroll')); });
      expect(container.querySelector('[data-floating-browser-bar]')).toBeNull();

      // Scroll card above top edge -> floating bar appears
      cardTop = -250;
      await act(async () => { viewportEl!.dispatchEvent(new Event('scroll')); });
      const floatingBar = container.querySelector<HTMLElement>('[data-floating-browser-bar]');
      expect(floatingBar).not.toBeNull();
      expect(floatingBar?.textContent).toMatch(/正在读取页面内容|Reading page/);
      expect(floatingBar?.textContent).toMatch(/demo\.example\.org/);

      // Clicking the floating bar opens the browser
      const openButton = floatingBar!.querySelector<HTMLButtonElement>('button[aria-label]');
      expect(openButton).not.toBeNull();
      await act(async () => { openButton!.click(); });
      expect(preview.openBrowserActivity).toHaveBeenCalledWith('conv-1', preview.data, false);

      // Card scrolls back into view -> floating bar hides
      cardTop = 80;
      await act(async () => { viewportEl!.dispatchEvent(new Event('scroll')); });
      expect(container.querySelector('[data-floating-browser-bar]')).toBeNull();

      // Card unmounted (virtualized offscreen) while still running -> floating bar appears
      await act(async () => root.render(<Harness mountCard={false} />));
      expect(container.querySelector('[data-floating-browser-bar]')).not.toBeNull();

      // Browser task ends -> floating bar disappears immediately
      preview.data = { ...preview.data, status: 'ended', available: false };
      await act(async () => root.render(<Harness mountCard={false} />));
      expect(container.querySelector('[data-floating-browser-bar]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });

  it('keeps explicit assistance actions for needs_user while placing Stop task in the header', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    const container = document.createElement('div');
    const root = createRoot(container);

    preview.data = {
      available: true,
      mode: 'managed',
      status: 'needs_user',
      runId: 'run-2',
      browserSessionId: 'session-2',
      assistanceId: 'wait-2',
      assistanceCategory: 'login',
      url: 'https://example.org/login',
      reason: 'Sign in required',
    };

    try {
      await act(async () => root.render(
        <MemoryRouter>
          <BrowserActivityCard conversationId="conv-2" runId="run-2" streaming={false} readonly={false} />
        </MemoryRouter>,
      ));

      expect(container.querySelector('button[aria-expanded]')).toBeNull();
      const buttons = Array.from(container.querySelectorAll('button'));
      expect(buttons.some((btn) => /去登录|Sign in|接管浏览器|Take control/.test(btn.textContent ?? ''))).toBe(true);
      expect(buttons.some((btn) => /已扫码，继续|Scanned, resume|已完成，继续|Done, resume/.test(btn.textContent ?? ''))).toBe(true);
      expect(buttons.some((btn) => /停止|Stop/.test(btn.textContent ?? ''))).toBe(true);
    } finally {
      await act(async () => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('omits redundant right-side CTA button on the floating pill during needs_user since the whole pill opens/takes over', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0);
      return 1;
    });
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    preview.data = {
      available: true,
      mode: 'extension',
      status: 'needs_user',
      runId: 'run-3',
      browserSessionId: 'session-3',
      assistanceId: 'wait-3',
      assistanceCategory: 'login',
      url: 'https://kyfw.12306.cn/otn/resources/login.html',
    };

    function FloatingOnlyHarness() {
      const scrollRef = useRef<HTMLDivElement>(null);
      return (
        <MemoryRouter>
          <div className="relative">
            <ChatFloatingBrowserBar conversationId="conv-3" scrollRef={scrollRef} live={false} />
            <div ref={scrollRef} />
          </div>
        </MemoryRouter>
      );
    }

    try {
      await act(async () => root.render(<FloatingOnlyHarness />));
      const floatingBar = container.querySelector<HTMLElement>('[data-floating-browser-bar]');
      expect(floatingBar).not.toBeNull();
      const buttons = Array.from(floatingBar!.querySelectorAll('button'));
      expect(buttons).toHaveLength(1);
      expect(floatingBar!.textContent).not.toMatch(/在 Chrome 中继续|Continue in Chrome|接管浏览器|Take control/);
      await act(async () => { buttons[0].click(); });
      expect(preview.openBrowserActivity).toHaveBeenCalledWith('conv-3', preview.data, false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
    }
  });
});
