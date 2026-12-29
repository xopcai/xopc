// @vitest-environment jsdom

import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ManagedBrowserTabSummary } from '@xopcai/browser-control-contract';

import { BrowserControlGlow } from '@/features/browser/browser-control-glow';
import {
  blendControlGlowLight,
  controlGlowLight,
  pointerGlow,
} from '@/features/browser/browser-control-glow-math';
import {
  MuseBrowserPanelHeader,
  MuseBrowserTabStrip,
} from '@/features/browser/browser-panel-header';
import {
  captureVideoTabSnapshot,
  TAB_CLOSE_WIDTH_LOCK_MS,
  TAB_HOVER_PREVIEW_DELAY_MS,
} from '@/features/browser/use-browser-tab-strip-motion';

describe('browser control glow math & tab strip motion', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean })
      .IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false })));
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('computes conic glow burst settle, requesting handoff blend, and shortest-arc pointer spotlight', () => {
    const start = controlGlowLight(0, 0.3);
    expect(start.proximity).toBe(30);

    const settled = controlGlowLight(1, 0.3);
    expect(settled.proximity).toBeCloseTo(51, 4);
    expect(settled.ambientMask).toBe(1);

    const blended = blendControlGlowLight(start, 0.3);
    expect(blended.proximity).toBeCloseTo(51, 4);

    // Center pointer has 0 proximity; right-edge pointer has 1 proximity.
    const rect = { left: 0, top: 0, width: 200, height: 100 };
    const center = pointerGlow(rect, 100, 50, 0);
    expect(center.proximity).toBe(0);

    const rightEdge = pointerGlow(rect, 200, 50, 0);
    expect(rightEdge.proximity).toBeCloseTo(1, 5);
    expect(rightEdge.angle).toBeCloseTo(90, 5);

    // Crossing 355° -> 5° takes the +10° shortest arc instead of -350°.
    const wrapped = pointerGlow(rect, 105, 0, 355);
    expect(wrapped.angle).toBeGreaterThan(355);
    expect(wrapped.angle).toBeLessThan(375);
  });

  it('anchors the rage-click glass hint outside the spring-nudged takeover button wrapper', () => {
    const onTakeover = vi.fn();
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        <MuseBrowserPanelHeader
          status={{
            available: true,
            mode: 'managed',
            interactive: true,
            browserSessionId: 'bs-1',
            status: 'running',
            ownControl: false,
            url: 'https://example.com',
            title: 'Example',
            viewport: { width: 1280, height: 720, version: 1 },
            controlEpoch: 1,
            privacyPaused: false,
          }}
          zh={false}
          busy={false}
          takeoverNudgeCount={1}
          takeoverHintVisible
          onDismissTakeoverHint={onDismiss}
          onTakeover={onTakeover}
          onHandback={vi.fn()}
          onStop={vi.fn()}
        />,
      );
    });

    const nudgeWrapper = container.querySelector('[data-takeover-nudge-button]');
    const hint = container.querySelector('[data-rage-click-hint]');
    expect(nudgeWrapper).not.toBeNull();
    expect(hint).not.toBeNull();
    // Detached coordinate space: hint must NOT be nested inside the vibrating wrapper.
    expect(nudgeWrapper?.contains(hint)).toBe(false);
  });

  it('locks remaining tab widths for 350ms on pointer-initiated close and shows 400ms hover preview', () => {
    const tabs: ManagedBrowserTabSummary[] = [
      { id: 'tab-1', title: 'Docs', url: 'https://docs.example.com', active: true },
      { id: 'tab-2', title: 'Dashboard', url: 'https://app.example.com', active: false },
      { id: 'tab-3', title: 'Settings', url: 'https://app.example.com/settings', active: false },
    ];
    const onCloseTab = vi.fn();

    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get: () => 520,
    });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 120,
      top: 40,
      right: 260,
      bottom: 68,
      width: 140,
      height: 28,
    } as DOMRect);

    act(() => {
      root.render(
        <MuseBrowserTabStrip
          tabs={tabs}
          zh={false}
          ownControl
          tabSnapshots={{ 'tab-2': 'blob:tab-2-frame' }}
          onSelectTab={vi.fn()}
          onCloseTab={onCloseTab}
        />,
      );
    });

    const strip = container.querySelector('[data-muse-browser-tabs]')!;
    expect(strip.getAttribute('data-browser-tabs-width-locked')).toBeNull();

    // Pointer click (detail: 1) closes the first tab -> locks width for 350ms.
    const closeFirstBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Close tab docs.example.com"]')!;
    act(() => {
      closeFirstBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    });
    expect(onCloseTab).toHaveBeenCalledWith('tab-1');
    expect(strip.getAttribute('data-browser-tabs-width-locked')).toBe('true');

    // Releases lock after 350ms.
    act(() => {
      vi.advanceTimersByTime(TAB_CLOSE_WIDTH_LOCK_MS);
    });
    expect(strip.getAttribute('data-browser-tabs-width-locked')).toBeNull();

    // Hovering inactive tab-2 for 400ms opens snapshot preview card.
    const tab2 = container.querySelector<HTMLElement>('[data-browser-tab-id="tab-2"]')!;
    act(() => {
      const overEvent = new MouseEvent('pointerover', { bubbles: true });
      Object.defineProperty(overEvent, 'pointerType', { value: 'mouse' });
      tab2.dispatchEvent(overEvent);
    });
    expect(document.querySelector('[data-browser-tab-preview="tab-2"]')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(TAB_HOVER_PREVIEW_DELAY_MS);
    });
    const preview = document.querySelector('[data-browser-tab-preview="tab-2"]');
    expect(preview).not.toBeNull();
    expect(preview?.querySelector('img')?.getAttribute('src')).toBe('blob:tab-2-frame');
    expect(preview?.textContent).toContain('Dashboard');
  });

  it('tracks stage pointermove directly in BrowserControlGlow without re-rendering host components', () => {
    let hostRenderCount = 0;

    function Host() {
      hostRenderCount += 1;
      const stageRef = useRef<HTMLDivElement | null>(null);
      return (
        <div ref={stageRef} data-managed-browser-stage style={{ position: 'relative', width: 200, height: 100 }}>
          <BrowserControlGlow tone="human" pointerTargetRef={stageRef} />
        </div>
      );
    }

    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      right: 200,
      bottom: 100,
      width: 200,
      height: 100,
    } as DOMRect);

    act(() => {
      root.render(<Host />);
    });
    const rendersAfterMount = hostRenderCount;
    const stage = container.querySelector<HTMLElement>('[data-managed-browser-stage]')!;

    act(() => {
      for (let i = 0; i < 15; i += 1) {
        const move = new MouseEvent('pointermove', { bubbles: true, clientX: 180 + i, clientY: 50 });
        stage.dispatchEvent(move);
      }
      stage.dispatchEvent(new MouseEvent('pointerleave', { bubbles: true }));
    });

    // Zero React re-renders of the host during high-frequency pointer movement.
    expect(hostRenderCount).toBe(rendersAfterMount);
    expect(container.querySelector('[data-control-glow-pointer]')).not.toBeNull();
  });

  it('captures a scaled JPEG thumbnail from a ready WebRTC video element', () => {
    const drawImage = vi.fn();
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage })),
      toDataURL: vi.fn(() => 'data:image/jpeg;base64,abc123'),
    } as unknown as HTMLCanvasElement;

    const notReadyVideo = {
      readyState: 1,
      videoWidth: 1280,
      videoHeight: 720,
    } as unknown as HTMLVideoElement;
    expect(captureVideoTabSnapshot(notReadyVideo, fakeCanvas)).toBeNull();

    const readyVideo = {
      readyState: 2,
      videoWidth: 1280,
      videoHeight: 720,
    } as unknown as HTMLVideoElement;
    const dataUrl = captureVideoTabSnapshot(readyVideo, fakeCanvas);
    expect(dataUrl).toBe('data:image/jpeg;base64,abc123');
    expect(fakeCanvas.width).toBe(360);
    expect(fakeCanvas.height).toBe(203);
    expect(drawImage).toHaveBeenCalledWith(readyVideo, 0, 0, 360, 203);
  });
});
