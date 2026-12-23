// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedBrowserOverlayTelemetry } from '@xopcai/browser-control-contract';

import { useLocaleStore } from '@/stores/locale-store';

import type { ManagedBrowserStatus, useManagedBrowserControl } from '../managed-browser-control';
import { ManagedBrowserSurface } from '../managed-browser-view';

let mockOverlay: ManagedBrowserOverlayTelemetry | null = null;
let mockPlaying = true;

vi.mock('../use-managed-browser-media', () => ({
  useManagedBrowserMedia: () => ({
    videoRef: { current: null },
    playing: mockPlaying,
    privacy: false,
    remoteFocus: null,
    overlay: mockOverlay,
    telemetry: { transport: 'webrtc', quality: 'normal' },
    sendInput: () => false,
    retryVideo: () => {},
  }),
}));

function makeStatus(overrides?: Partial<ManagedBrowserStatus>): ManagedBrowserStatus {
  return {
    available: true,
    mode: 'managed',
    interactive: true,
    webrtcAvailable: true,
    status: 'running',
    browserSessionId: 'sess-p0',
    url: 'https://example.com/checkout',
    title: 'Checkout',
    viewport: { width: 1280, height: 720, version: 1, preset: 'desktop' },
    ownControl: false,
    controlEpoch: 1,
    privacyPaused: false,
    ...overrides,
  };
}

function makeControl(status: ManagedBrowserStatus): ReturnType<typeof useManagedBrowserControl> {
  return {
    status,
    resolved: true,
    clientId: '00000000-0000-4000-8000-000000000001',
    statusRef: { current: status },
    refresh: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    changeControl: vi.fn(async () => {}),
    setViewportPreset: vi.fn(async () => {}),
    stopTask: vi.fn(async () => {}),
    busy: false,
    error: '',
  };
}

describe('ManagedBrowserSurface P0 interactions (overlay, approval pill, click-to-takeover, Esc×2, fullscreen)', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    useLocaleStore.setState({ language: 'en' });
    mockOverlay = null;
    mockPlaying = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    vi.useRealTimers();
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('renders client-side vector overlay cursor, target box, and ambient blue border', async () => {
    mockOverlay = {
      phase: 'acting',
      label: 'Clicking Submit',
      x: 0.4,
      y: 0.5,
      targetRect: { x: 0.35, y: 0.45, width: 0.12, height: 0.08 },
      ripple: true,
      seq: 3,
    };
    const control = makeControl(makeStatus());
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    expect(container.querySelector('[data-overlay-ambient="blue"]')).not.toBeNull();
    expect(container.querySelector('[data-overlay-target-rect]')).not.toBeNull();
    const cursor = container.querySelector('[data-overlay-cursor]');
    expect(cursor).not.toBeNull();
    expect(cursor?.textContent).toContain('Clicking Submit');
    expect(container.querySelector('[data-overlay-ripple]')).not.toBeNull();
  });

  it('keeps thinking phase calm with ambient blue ring only and no fake cursor or target box', async () => {
    mockOverlay = {
      phase: 'thinking',
      label: 'Thinking...',
      x: 0.45,
      y: 0.35,
      targetRect: { x: 0.35, y: 0.3, width: 0.12, height: 0.08 },
      ripple: true,
      seq: 4,
    };
    const control = makeControl(makeStatus());
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    expect(container.querySelector('[data-overlay-ambient="blue"]')).not.toBeNull();
    expect(container.querySelector('[data-overlay-cursor]')).toBeNull();
    expect(container.querySelector('[data-overlay-target-rect]')).toBeNull();
    expect(container.querySelector('[data-overlay-ripple]')).toBeNull();
  });

  it('renders target-anchored approval pill with 350ms arming delay and submits approve decision', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 202 }));
    vi.stubGlobal('fetch', fetchMock);

    const status = makeStatus({
      approvalPending: true,
      pendingApproval: {
        requestId: 'clar-1',
        version: 2,
        operation: 'Submit form',
        target: 'https://example.com/submit',
        impact: 'email: alice@example.com',
        question: 'Allow this browser task to submit form on example.com?',
        targetRect: { x: 0.5, y: 0.6, width: 0.14, height: 0.06 },
      },
    });
    const control = makeControl(status);
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    const pill = container.querySelector('[data-browser-approval-pill]');
    expect(pill).not.toBeNull();
    expect(container.querySelector('[data-overlay-approval-rect]')).not.toBeNull();
    const approveBtn = Array.from(pill!.querySelectorAll('button')).find((b) => /Approve/.test(b.textContent ?? ''));
    expect(approveBtn).toBeDefined();
    // Arming delay prevents accidental immediate clicks.
    expect(approveBtn!.disabled).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(360);
    });
    expect(approveBtn!.disabled).toBe(false);

    await act(async () => {
      approveBtn!.click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain('/api/clarifications/clar-1/responses');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(body).toMatchObject({ action: 'answer', decision: 'approve', expectedVersion: 2 });
    expect(control.refresh).toHaveBeenCalled();
  });

  it('triggers seamless direct-click takeover on click inside the live video, but ignores drags or pending approvals', async () => {
    const status = makeStatus();
    const control = makeControl(status);
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    const video = container.querySelector('video')!;
    expect(video).not.toBeNull();

    // Drag > 12px should not trigger takeover
    await act(async () => {
      video.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true }));
      video.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientX: 140, clientY: 100, bubbles: true }));
    });
    expect(control.changeControl).not.toHaveBeenCalled();

    // Deliberate click triggers takeover
    await act(async () => {
      video.dispatchEvent(new MouseEvent('pointerdown', { button: 0, clientX: 100, clientY: 100, bubbles: true }));
      video.dispatchEvent(new MouseEvent('pointerup', { button: 0, clientX: 102, clientY: 101, bubbles: true }));
    });
    expect(control.changeControl).toHaveBeenCalledWith('takeover');
  });

  it('arms Esc×2 emergency stop on 1st Esc, ignores bounce/other keys, and stops on 2nd Esc', async () => {
    vi.useFakeTimers({ now: 100_000 });
    const control = makeControl(makeStatus());
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    // 1st Esc arms
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-browser-esc-armed]')).not.toBeNull();
    expect(control.stopTask).not.toHaveBeenCalled();

    // Another key disarms
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    });
    expect(container.querySelector('[data-browser-esc-armed]')).toBeNull();

    // 1st Esc again, then bounce < 80ms ignored, then real 2nd Esc stops
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await act(async () => {
      vi.advanceTimersByTime(40);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(control.stopTask).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(150);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(control.stopTask).toHaveBeenCalledTimes(1);
  });

  it('renders floating controls inside stage during fullscreen', async () => {
    const control = makeControl(makeStatus());
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    const stage = container.querySelector('[data-managed-browser-stage]')!;
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: stage });
    await act(async () => {
      document.dispatchEvent(new Event('fullscreenchange'));
    });

    const dock = container.querySelector('[data-browser-fullscreen-dock]');
    expect(dock).not.toBeNull();
    expect(dock?.textContent).toContain('Stop');
    expect(dock?.textContent).toContain('Take over');

    // Pressing Escape while fullscreen exits fullscreen natively and must NOT arm Esc×2 task stop.
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[data-browser-esc-armed]')).toBeNull();
    expect(control.stopTask).not.toHaveBeenCalled();

    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: null });
  });

  it('prefers newer DataChannel idle overlay seq over stale polled status overlay', async () => {
    mockOverlay = { phase: 'idle', seq: 5 };
    const control = makeControl(makeStatus({
      overlay: { phase: 'acting', label: 'Stale click', x: 0.5, y: 0.5, seq: 4 },
    }));
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

    expect(container.querySelector('[data-overlay-cursor]')).toBeNull();
  });

  it('suppresses duplicate client blue ambient border when driver already renders an in-page overlay', async () => {
    const extControl = makeControl(makeStatus({ driver: 'extension', status: 'running', ownControl: false }));
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={extControl} />));
    expect(container.querySelector('[data-overlay-ambient="blue"]')).toBeNull();

    // Still shows human ring when user takes control and amber ring when action is needed.
    const humanControl = makeControl(makeStatus({ driver: 'extension', status: 'human', ownControl: true }));
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={humanControl} />));
    expect(container.querySelector('[data-overlay-ambient="human"]')).not.toBeNull();

    const needsUserControl = makeControl(makeStatus({ driver: 'desktop', status: 'needs_user', ownControl: false }));
    await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={needsUserControl} />));
    expect(container.querySelector('[data-overlay-ambient="amber"]')).not.toBeNull();
  });

  it('keeps overlay box steady across snapshot frame swaps when naturalWidth briefly resets to 0', async () => {
    mockPlaying = false;
    let frameSeq = 0;
    let releaseNextFrame: (() => void) | null = null;
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:frame-${++frameSeq}`);
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const fetchMock = vi.fn(async () => {
      if (frameSeq >= 2) {
        return await new Promise<Response>(() => {});
      }
      if (frameSeq === 1) {
        await new Promise<void>((resolve) => { releaseNextFrame = resolve; });
      }
      return new Response(new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]), {
        status: 200,
        headers: { 'Content-Type': 'image/jpeg', 'X-Xopc-Preview-Frame': String(frameSeq + 1) },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const control = makeControl(makeStatus({
      webrtcAvailable: false,
      driver: 'playwright',
      viewport: { width: 1276, height: 726, version: 1, preset: 'desktop' },
    }));

    try {
      await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-1" control={control} />));

      const stage = container.querySelector<HTMLDivElement>('[data-managed-browser-stage]')!;
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1276, 800));

      // Wait for frame-1 to mount <img>.
      await vi.waitFor(() => {
        expect(container.querySelector<HTMLImageElement>('img[data-managed-browser-frame="snapshot"]')?.getAttribute('src')).toBe('blob:frame-1');
      });

      const img = container.querySelector<HTMLImageElement>('img[data-managed-browser-frame="snapshot"]')!;
      vi.spyOn(img, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1276, 800));

      // Simulate decoded frame-1 with non-16:9 aspect ratio (1276x726 -> aspect 1.758).
      let currentNaturalWidth = 1276;
      let currentNaturalHeight = 726;
      Object.defineProperty(img, 'naturalWidth', { configurable: true, get: () => currentNaturalWidth });
      Object.defineProperty(img, 'naturalHeight', { configurable: true, get: () => currentNaturalHeight });

      await act(async () => {
        img.dispatchEvent(new Event('load'));
      });

      const overlayFrame = container.querySelector('[data-overlay-ambient="blue"]')?.parentElement as HTMLElement | null;
      expect(overlayFrame).not.toBeNull();
      expect(overlayFrame?.style.height).toBe('726px');
      expect(overlayFrame?.style.top).toBe('37px');

      // Frame-2 arrives while browser transiently reports naturalWidth = 0 before decode completes.
      currentNaturalWidth = 0;
      currentNaturalHeight = 0;
      await act(async () => {
        releaseNextFrame?.();
      });
      await vi.waitFor(() => {
        expect(img.getAttribute('src')).toBe('blob:frame-2');
      });

      // Overlay frame must NOT jump to 16:9 (717.75px) during frame swap, and frame-1 URL stays alive until next swap.
      expect(overlayFrame?.style.height).toBe('726px');
      expect(overlayFrame?.style.top).toBe('37px');
      expect(revokeObjectURL).not.toHaveBeenCalledWith('blob:frame-1');
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
    }
  });

  it('renders client-side vector overlay from snapshot frame headers when extension confirms overlay suppression', async () => {
    mockPlaying = false;
    let frameSeq = 0;
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:ext-frame-${++frameSeq}`);
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});

    const encodedOverlay = btoa(
      String.fromCharCode(...new TextEncoder().encode(JSON.stringify({
        phase: 'acting',
        label: '正在点击查询',
        x: 0.78,
        y: 0.25,
        targetRect: { x: 0.74, y: 0.22, width: 0.08, height: 0.05 },
        ripple: true,
        seq: 9,
      }))),
    );

    const fetchMock = vi.fn(async () => {
      if (frameSeq >= 1) {
        return await new Promise<Response>(() => {});
      }
      return new Response(new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]), {
        status: 200,
        headers: {
          'Content-Type': 'image/jpeg',
          'X-Xopc-Preview-Frame': '1',
          'X-Xopc-Preview-InPage-Overlay': '0',
          'X-Xopc-Preview-Overlay': encodedOverlay,
        },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const control = makeControl(makeStatus({
      webrtcAvailable: false,
      driver: 'extension',
      status: 'running',
      ownControl: false,
    }));

    try {
      await act(async () => root.render(<ManagedBrowserSurface conversationId="conv-ext" control={control} />));

      await vi.waitFor(() => {
        expect(container.querySelector('[data-overlay-ambient="blue"]')).not.toBeNull();
        expect(container.querySelector('[data-overlay-cursor]')?.textContent).toContain('正在点击查询');
        expect(container.querySelector('[data-overlay-target-rect]')).not.toBeNull();
      });
    } finally {
      createObjectURL.mockRestore();
      revokeObjectURL.mockRestore();
    }
  });
});
