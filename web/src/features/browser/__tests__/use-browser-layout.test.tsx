// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useBrowserLayout } from '../use-browser-layout';

function Harness({ id, visible }: { id: string; visible: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useBrowserLayout(ref, id, visible);
  return <div ref={ref} data-testid="browser-box" />;
}

function mockBox(el: Element, rect: { x: number; y: number; width: number; height: number }) {
  const domRect = {
    x: rect.x,
    y: rect.y,
    left: rect.x,
    top: rect.y,
    right: rect.x + rect.width,
    bottom: rect.y + rect.height,
    width: rect.width,
    height: rect.height,
    toJSON: () => rect,
  } as DOMRect;
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(domRect);
  vi.spyOn(el, 'getClientRects').mockReturnValue([domRect] as unknown as DOMRectList);
  Object.defineProperty(el, 'getAnimations', { value: () => [], configurable: true });
}

describe('useBrowserLayout', () => {
  let root: ReturnType<typeof createRoot> | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = undefined;
    container?.remove();
    container = undefined;
    document.body.innerHTML = '';
    delete window.electronAPI;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('does not attach DOM observers when visible is false', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const present = vi.fn(async () => {});
    window.electronAPI = { browser: { present } } as any;
    const observeResize = vi.fn();
    const observeMutation = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      observe = observeResize;
      disconnect = vi.fn();
    });
    vi.stubGlobal('MutationObserver', class {
      observe = observeMutation;
      disconnect = vi.fn();
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(<Harness id="tab-1" visible={false} />));

    expect(observeResize).not.toHaveBeenCalled();
    expect(observeMutation).not.toHaveBeenCalled();
    expect(present).toHaveBeenCalledWith('tab-1', null, { readOnly: false });
  });

  it('ignores non-overlapping Radix poppers and only hides when an overlay intersects the browser surface', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const present = vi.fn(async () => {});
    window.electronAPI = { browser: { present } } as any;

    let rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('ResizeObserver', class {
      observe = vi.fn();
      disconnect = vi.fn();
    });

    let mutationCallback: MutationCallback | undefined;
    vi.stubGlobal('MutationObserver', class {
      constructor(cb: MutationCallback) {
        mutationCallback = cb;
      }
      observe = vi.fn();
      disconnect = vi.fn();
    });

    const flushRaf = () => {
      const pending = rafCallbacks;
      rafCallbacks = [];
      for (const cb of pending) cb(0);
    };

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(<Harness id="tab-1" visible />));

    const box = container.querySelector('[data-testid="browser-box"]')!;
    mockBox(box, { x: 600, y: 80, width: 500, height: 600 });

    flushRaf();
    expect(present).toHaveBeenLastCalledWith('tab-1', { x: 600, y: 80, width: 500, height: 600 }, { readOnly: false });
    present.mockClear();

    // Unrelated chat DOM mutation should not schedule a layout sync.
    const chatMessage = document.createElement('div');
    document.body.append(chatMessage);
    mutationCallback?.([{
      type: 'childList',
      target: document.body,
      addedNodes: [chatMessage] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    } as unknown as MutationRecord], {} as MutationObserver);
    expect(rafCallbacks).toHaveLength(0);

    // Non-overlapping tooltip/popper on the left sidebar should NOT hide the WebContentsView.
    const sidebarPopper = document.createElement('div');
    sidebarPopper.setAttribute('data-radix-popper-content-wrapper', '');
    document.body.append(sidebarPopper);
    mockBox(sidebarPopper, { x: 40, y: 120, width: 180, height: 40 });
    mutationCallback?.([{
      type: 'childList',
      target: document.body,
      addedNodes: [sidebarPopper] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    } as unknown as MutationRecord], {} as MutationObserver);
    expect(rafCallbacks).toHaveLength(1);
    flushRaf();
    expect(present).not.toHaveBeenCalled();

    // Overlapping dialog over the browser pane MUST hide the WebContentsView.
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    document.body.append(modal);
    mockBox(modal, { x: 400, y: 100, width: 400, height: 300 });
    mutationCallback?.([{
      type: 'childList',
      target: document.body,
      addedNodes: [modal] as unknown as NodeList,
      removedNodes: [] as unknown as NodeList,
    } as unknown as MutationRecord], {} as MutationObserver);
    flushRaf();
    expect(present).toHaveBeenCalledWith('tab-1', null, { readOnly: false });
  });

  it('does not hide the native WebContentsView for non-layout ancestor transitions like opacity', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const present = vi.fn(async () => {});
    window.electronAPI = { browser: { present } } as any;

    let rafCallbacks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    vi.stubGlobal('ResizeObserver', class {
      observe = vi.fn();
      disconnect = vi.fn();
    });
    vi.stubGlobal('MutationObserver', class {
      observe = vi.fn();
      disconnect = vi.fn();
    });

    const flushRaf = () => {
      const pending = rafCallbacks;
      rafCallbacks = [];
      for (const cb of pending) cb(0);
    };

    container = document.createElement('div');
    container.setAttribute('data-right-workspace', '');
    document.body.append(container);
    root = createRoot(container);
    act(() => root!.render(<Harness id="tab-1" visible />));

    const box = container.querySelector('[data-testid="browser-box"]')!;
    mockBox(box, { x: 600, y: 80, width: 500, height: 600 });
    Object.defineProperty(container, 'getAnimations', {
      value: () => [{ playState: 'running', transitionProperty: 'opacity' }],
      configurable: true,
    });

    flushRaf();
    expect(present).toHaveBeenLastCalledWith('tab-1', { x: 600, y: 80, width: 500, height: 600 }, { readOnly: false });
  });
});
