// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  notifyChatVirtualScrollMounted,
  registerChatVirtualScroll,
} from '@/features/chat/scroll/chat-virtual-scroll';

import type { Message } from '@/features/chat/messages/messages.types';
import {
  useChatScrollViewport,
  type UseChatScrollViewportResult,
} from '@/features/chat/scroll/use-chat-scroll-viewport';

const chatMessages: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'Question' }], timestamp: 1 },
];

describe('useChatScrollViewport', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let resizeCallback: ResizeObserverCallback | null;
  let resizeObserver: ResizeObserver | null;
  let viewport: UseChatScrollViewportResult | null;
  let observers: Map<Element, () => void>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    resizeCallback = null;
    resizeObserver = null;
    viewport = null;
    observers = new Map();
    const frames = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
    const flushFrames = () => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback(0));
    };

    class ResizeObserverMock implements ResizeObserver {
      constructor(private callback: ResizeObserverCallback) {
        resizeCallback = (...args) => { callback(...args); flushFrames(); };
        resizeObserver = this;
      }

      disconnect() {}
      observe(target: Element) {
        observers.set(target, () => { this.callback([], this); flushFrames(); });
      }
      unobserve() {}
    }

    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  function Harness({ loadOlder, messages = chatMessages, conversationId = 'session-1', streaming = false, withComposer = false, withBanners = false }: { loadOlder?: () => void; messages?: Message[]; conversationId?: string; streaming?: boolean; withComposer?: boolean; withBanners?: boolean }) {
    viewport = useChatScrollViewport({
      hasToken: true,
      showSessionLoading: false,
      conversationId,
      chatMessages: messages,
      streaming,
      hasMore: Boolean(loadOlder),
      loadingMore: false,
      loadMoreMessages: loadOlder ?? (() => {}),
    });
    return (
      <>
      <div ref={viewport.scrollRef} onScroll={viewport.onScroll}>
        {withBanners ? <div data-chat-viewport-banners /> : null}
        <div ref={viewport.registerListContentRef}>
          {messages.map((message, index) => <div key={index} data-chat-message-row data-message-render-key={message.renderKey} />)}
          <div ref={viewport.replySpaceRef} data-chat-reply-space />
        </div>
      </div>
      {withComposer ? <div ref={viewport.composerDockRef} data-test-composer-dock /> : null}
      </>
    );
  }

  it('loads older messages on upward input when the tail cannot scroll', () => {
    const loadOlder = vi.fn();
    act(() => root.render(<Harness loadOlder={loadOlder} />));
    const el = container.firstElementChild as HTMLDivElement;
    Object.defineProperties(el, { clientHeight: { value: 600 }, scrollHeight: { value: 600 } });
    act(() => el.dispatchEvent(new WheelEvent('wheel', { deltaY: 120 })));
    expect(loadOlder).not.toHaveBeenCalled();
    act(() => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })));
    expect(loadOlder).toHaveBeenCalledOnce();
  });

  it.each(['wheel', 'touch', 'scrollbar', 'keyboard'] as const)('only shows the bottom button when scrolling toward newer messages by %s', (input) => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      clientWidth: { value: 300 },
      scrollHeight: { value: 2000 },
    });
    const gesture = (delta: number, top: number) => {
      act(() => {
        if (input === 'wheel') {
          el.dispatchEvent(new WheelEvent('wheel', { deltaY: delta }));
        } else if (input === 'touch') {
          el.dispatchEvent(new TouchEvent('touchstart', { touches: [{ clientX: 20, clientY: 200 } as Touch] }));
          el.dispatchEvent(new TouchEvent('touchmove', { touches: [{ clientX: 20, clientY: 200 - delta } as Touch] }));
        } else if (input === 'scrollbar') {
          el.dispatchEvent(new MouseEvent('pointerdown', { clientX: 305 }));
        } else {
          el.dispatchEvent(new KeyboardEvent('keydown', { key: delta > 0 ? 'PageDown' : 'PageUp' }));
        }
        el.scrollTop = top;
        viewport?.onScroll();
        window.dispatchEvent(new Event('pointerup'));
      });
    };

    act(() => {
      el.scrollTop = 800;
      viewport?.onScroll();
    });
    expect(viewport?.showScrollToBottom).toBe(false);
    gesture(-200, 600);
    expect(viewport?.showScrollToBottom).toBe(false);
    gesture(200, 800);
    expect(viewport?.showScrollToBottom).toBe(true);
    gesture(-100, 700);
    expect(viewport?.showScrollToBottom).toBe(false);
    gesture(200, 900);
    expect(viewport?.showScrollToBottom).toBe(true);
    gesture(700, 1600);
    expect(viewport?.showScrollToBottom).toBe(false);
  });

  it('accumulates small touch drag steps and hides the bottom button on reading jumps', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      clientWidth: { value: 300 },
      scrollHeight: { value: 2000 },
    });

    act(() => {
      el.scrollTop = 800;
      viewport?.onScroll();
    });
    expect(viewport?.showScrollToBottom).toBe(false);

    // Slow 120Hz touch drag toward newer messages (1.5px per frame).
    act(() => {
      el.dispatchEvent(new TouchEvent('touchstart', { touches: [{ clientX: 20, clientY: 200 } as Touch] }));
      el.dispatchEvent(new TouchEvent('touchmove', { touches: [{ clientX: 20, clientY: 198.5 } as Touch] }));
      el.dispatchEvent(new TouchEvent('touchmove', { touches: [{ clientX: 20, clientY: 197 } as Touch] }));
      el.dispatchEvent(new TouchEvent('touchend', { touches: [] }));
    });
    expect(viewport?.showScrollToBottom).toBe(true);

    // Programmatic reading jump (e.g. timeline/search) hides the bottom button again.
    act(() => {
      el.dispatchEvent(new Event('chat-scroll-reading'));
    });
    expect(viewport?.showScrollToBottom).toBe(false);
  });

  it('reserves space for the floating dock as it grows without moving a history reader', () => {
    let dockHeight = 120;
    const original = HTMLElement.prototype.getBoundingClientRect;
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.hasAttribute('data-test-composer-dock') ? { height: dockHeight } as DOMRect : original.call(this);
    });
    act(() => root.render(<Harness withComposer />));
    const el = container.firstElementChild as HTMLDivElement;
    const dock = container.querySelector('[data-test-composer-dock]')!;
    expect(el.style.paddingBottom).toBe('136px');
    expect(el.style.scrollPaddingBottom).toBe('136px');

    let top = 100;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => 1000 + parseFloat(el.style.paddingBottom) },
      scrollTop: { get: () => top, set: (value: number) => { top = value; } },
    });
    act(() => viewport?.onScroll());
    act(() => {
      dockHeight = 240;
      observers.get(dock)?.();
    });
    expect(el.style.paddingBottom).toBe('256px');
    expect(el.style.scrollPaddingBottom).toBe('256px');
    expect(top).toBe(100);
    act(() => {
      dockHeight = 120;
      observers.get(dock)?.();
    });
    expect(el.style.paddingBottom).toBe('136px');
    expect(top).toBe(100);
    measure.mockRestore();
  });

  it('follows a late inline banner at the tail and compensates its height while reading', () => {
    act(() => root.render(<Harness withBanners />));
    const el = container.firstElementChild as HTMLDivElement;
    const banner = el.firstElementChild as HTMLDivElement;
    const unregister = registerChatVirtualScroll(el, { end: vi.fn(), reveal: () => false });
    let height = 0;
    let top = 2400;
    vi.spyOn(banner, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 720, height));
    Object.defineProperties(el, {
      clientHeight: { value: 600 },
      scrollHeight: { get: () => 3000 + height },
      scrollTop: { get: () => top, set: value => { top = Math.min(value, 2400 + height); } },
    });
    act(() => observers.get(el)?.());
    height = 33;
    act(() => observers.get(banner)?.());
    expect(top).toBe(2433);
    act(() => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -600 }));
      el.scrollTop -= 600;
      viewport?.onScroll();
    });
    height = 0;
    act(() => observers.get(banner)?.());
    expect(top).toBe(1800);
    height = 33;
    act(() => observers.get(banner)?.());
    expect(top).toBe(1833);
    unregister();
  });

  it('keeps the same screen line when a top banner resizes a virtual history viewport', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    const unregister = registerChatVirtualScroll(el, { end: vi.fn(), reveal: () => false });
    let y = 40;
    let bottom = 900;
    const measure = vi.spyOn(el, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, y, 720, bottom - y));
    Object.defineProperties(el, {
      clientHeight: { get: () => bottom - y },
      scrollHeight: { value: 3000 },
    });
    act(() => {
      el.scrollTop = 1000;
      viewport?.onScroll();
      observers.get(el)?.();
    });
    y += 41;
    act(() => observers.get(el)?.());
    expect(el.scrollTop).toBe(1041);
    y -= 41;
    act(() => observers.get(el)?.());
    expect(el.scrollTop).toBe(1000);
    bottom -= 120;
    act(() => observers.get(el)?.());
    expect(el.scrollTop).toBe(1000);
    measure.mockRestore();
    unregister();
  });

  it('follows committed virtual measurements before another frame without moving history readers', async () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    let top = 600;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 400); } },
    });
    const seek = vi.fn();
    const unregister = registerChatVirtualScroll(el, { end: seek, reveal: () => false });
    const measured = document.createElement('div');
    measured.dataset.virtuosoScroller = 'true';
    el.firstElementChild!.append(measured);
    await act(async () => {
      height = 1050;
      measured.style.height = '1050px';
      await Promise.resolve();
    });
    expect(top).toBe(650);
    expect(seek).not.toHaveBeenCalled();
    act(() => { top = 100; viewport?.onScroll(); });
    await act(async () => {
      height = 1100;
      measured.style.height = '1100px';
      await Promise.resolve();
    });
    expect(top).toBe(100);
    unregister();
  });

  it('follows a final wrapped line committed after layout until virtualization measures it', async () => {
    act(() => root.render(<Harness streaming />));
    const el = container.firstElementChild as HTMLDivElement;
    const scroller = el.firstElementChild as HTMLDivElement;
    scroller.dataset.virtuosoScroller = 'true';
    const footer = el.querySelector<HTMLElement>('[data-chat-reply-space]')!;
    let height = 1000;
    let top = 600;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => Math.max(height, parseFloat(scroller.style.minHeight) || 0) },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, el.scrollHeight - 400); } },
    });
    const unregister = registerChatVirtualScroll(el, { end: vi.fn(), reveal: () => false });
    scroller.getBoundingClientRect = () => ({ top: -top, height } as DOMRect);
    let extent = height;
    footer.getBoundingClientRect = () => ({ bottom: extent - top } as DOMRect);
    act(() => root.render(<Harness />));
    extent += 27;
    await act(async () => { await Promise.resolve(); });
    expect(top).toBe(627);
    height = extent;
    act(() => { observers.get(scroller)?.(); observers.get(scroller)?.(); });
    expect(scroller.style.minHeight).toBe('');
    expect(top).toBe(627);
    unregister();
  });

  it('clamps Virtuoso overestimate when newly appended rows are shorter than defaultItemHeight', async () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    const scroller = el.firstElementChild as HTMLDivElement;
    scroller.dataset.virtuosoScroller = 'true';
    const itemList = document.createElement('div');
    itemList.dataset.testid = 'virtuoso-item-list';
    itemList.style.paddingBottom = '0px';
    scroller.prepend(itemList);
    const footer = el.querySelector<HTMLElement>('[data-chat-reply-space]')!;
    let estimatedHeight = 1000;
    const actualExtent = 1200;
    let top = 600;
    scroller.style.height = `${estimatedHeight}px`;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: {
        get: () => {
          const maxH = parseFloat(scroller.style.maxHeight);
          const effective = Number.isFinite(maxH) && maxH > 0 ? Math.min(estimatedHeight, maxH) : estimatedHeight;
          return Math.max(effective, parseFloat(scroller.style.minHeight) || 0);
        },
      },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, el.scrollHeight - 400); } },
    });
    const unregister = registerChatVirtualScroll(el, { end: () => { top = el.scrollHeight - 400; }, reveal: () => false });
    scroller.getBoundingClientRect = () => ({ top: -top, height: estimatedHeight } as DOMRect);
    footer.getBoundingClientRect = () => ({ bottom: actualExtent - top } as DOMRect);

    act(() => viewport?.reserveReplySpace('sent-short'));
    // Virtuoso inflates scroller height by 2 * 210px before measuring the newly appended rows.
    estimatedHeight = 1420;
    scroller.style.height = `${estimatedHeight}px`;
    act(() => root.render(<Harness messages={[...chatMessages, { role: 'user', renderKey: 'sent-short', content: [] }]} />));
    await act(async () => { await Promise.resolve(); });

    expect(scroller.style.maxHeight).toBe('1200px');
    expect(top).toBe(800);

    // A same-frame rerender (e.g. streaming flipping true) before Virtuoso commits its measured height
    // must keep the clamp active rather than releasing it prematurely in effect cleanup.
    act(() => root.render(<Harness streaming messages={[...chatMessages, { role: 'user', renderKey: 'sent-short', content: [] }]} />));
    await act(async () => { await Promise.resolve(); });
    expect(scroller.style.maxHeight).toBe('1200px');
    expect(top).toBe(800);

    // Once Virtuoso commits its measured height, MutationObserver immediately releases maxHeight without a jump.
    await act(async () => {
      estimatedHeight = actualExtent;
      scroller.style.height = `${actualExtent}px`;
      await Promise.resolve();
    });
    expect(scroller.style.maxHeight).toBe('');
    expect(top).toBe(800);
    unregister();
  });

  it('does not clamp Virtuoso maxHeight when unmounted items remain below the rendered list', async () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    const scroller = el.firstElementChild as HTMLDivElement;
    scroller.dataset.virtuosoScroller = 'true';
    const itemList = document.createElement('div');
    itemList.dataset.testid = 'virtuoso-item-list';
    itemList.style.paddingBottom = '210px';
    scroller.prepend(itemList);
    const footer = el.querySelector<HTMLElement>('[data-chat-reply-space]')!;
    let estimatedHeight = 1000;
    const top = 600;
    scroller.style.height = `${estimatedHeight}px`;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => estimatedHeight },
      scrollTop: { get: () => top, set: () => {} },
    });
    const unregister = registerChatVirtualScroll(el, { end: vi.fn(), reveal: () => false });
    scroller.getBoundingClientRect = () => ({ top: -top, height: estimatedHeight } as DOMRect);
    footer.getBoundingClientRect = () => ({ bottom: 1200 - top } as DOMRect);

    act(() => viewport?.reserveReplySpace('sent-unmounted'));
    estimatedHeight = 1420;
    scroller.style.height = `${estimatedHeight}px`;
    act(() => root.render(<Harness messages={[...chatMessages, { role: 'user', renderKey: 'sent-unmounted', content: [] }]} />));
    await act(async () => { await Promise.resolve(); });

    expect(scroller.style.maxHeight).toBe('');
    unregister();
  });

  it('clamps Virtuoso initial tail underestimate on session open and virtual mount before first paint', async () => {
    act(() => root.render(<Harness conversationId="session-a" />));
    const el = container.firstElementChild as HTMLDivElement;
    const scroller = el.firstElementChild as HTMLDivElement;
    scroller.dataset.virtuosoScroller = 'true';
    const itemList = document.createElement('div');
    itemList.dataset.testid = 'virtuoso-item-list';
    itemList.style.paddingBottom = '0px';
    scroller.prepend(itemList);
    const footer = el.querySelector<HTMLElement>('[data-chat-reply-space]')!;
    let estimatedHeight = 1830;
    const actualExtent = 1958;
    let top = 0;
    scroller.style.height = `${estimatedHeight}px`;
    Object.defineProperties(el, {
      clientHeight: { value: 900 },
      scrollHeight: {
        get: () => {
          const maxH = parseFloat(scroller.style.maxHeight);
          const effective = Number.isFinite(maxH) && maxH > 0 ? Math.min(estimatedHeight, maxH) : estimatedHeight;
          return Math.max(effective, parseFloat(scroller.style.minHeight) || 0) + 272;
        },
      },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, el.scrollHeight - 900)); } },
    });
    const unregister = registerChatVirtualScroll(el, { end: () => { top = el.scrollHeight - 900; }, reveal: () => false });
    scroller.getBoundingClientRect = () => ({ top: -top, height: estimatedHeight } as DOMRect);
    footer.getBoundingClientRect = () => ({ bottom: actualExtent - top } as DOMRect);

    // Switching to another session with a tall tail row clamps minHeight synchronously before paint.
    act(() => root.render(<Harness conversationId="session-b" />));
    expect(scroller.style.minHeight).toBe('1958px');
    expect(top).toBe(1330);

    // Once Virtuoso commits the measured height, minHeight releases without shifting scrollTop.
    await act(async () => {
      estimatedHeight = actualExtent;
      scroller.style.height = `${actualExtent}px`;
      await Promise.resolve();
    });
    expect(scroller.style.minHeight).toBe('');
    expect(top).toBe(1330);

    // Late virtualizer mount while following also clamps before paint.
    estimatedHeight = 1830;
    scroller.style.height = `${estimatedHeight}px`;
    top = 1202;
    act(() => {
      notifyChatVirtualScrollMounted(el);
    });
    expect(scroller.style.minHeight).toBe('1958px');
    expect(top).toBe(1330);
    unregister();
  });

  it('reconciles Virtuoso tail extent before paint when overscan mounts shorter or taller rows above the tail', async () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    const scroller = el.firstElementChild as HTMLDivElement;
    scroller.dataset.virtuosoScroller = 'true';
    const itemList = document.createElement('div');
    itemList.dataset.testid = 'virtuoso-item-list';
    itemList.style.paddingTop = '630px';
    itemList.style.paddingBottom = '0px';
    scroller.prepend(itemList);
    const footer = el.querySelector<HTMLElement>('[data-chat-reply-space]')!;
    let estimatedHeight = 1958;
    let actualExtent = 1958;
    let top = 1330;
    scroller.style.height = `${estimatedHeight}px`;
    Object.defineProperties(el, {
      clientHeight: { value: 900 },
      scrollHeight: {
        get: () => {
          const maxH = parseFloat(scroller.style.maxHeight);
          const effective = Number.isFinite(maxH) && maxH > 0 ? Math.min(estimatedHeight, maxH) : estimatedHeight;
          return Math.max(effective, parseFloat(scroller.style.minHeight) || 0) + 272;
        },
      },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, el.scrollHeight - 900)); } },
    });
    const unregister = registerChatVirtualScroll(el, { end: () => { top = el.scrollHeight - 900; }, reveal: () => false });
    scroller.getBoundingClientRect = () => ({ top: -top, height: estimatedHeight } as DOMRect);
    footer.getBoundingClientRect = () => ({ bottom: actualExtent - top } as DOMRect);

    // 1. Overscan mounts a shorter row above the tail (117px actual vs 210px estimate -> -93px).
    await act(async () => {
      actualExtent = 1865;
      itemList.style.paddingTop = '420px';
      itemList.append(document.createElement('div'));
      await Promise.resolve();
    });
    expect(scroller.style.maxHeight).toBe('1865px');
    expect(top).toBe(1237);

    // Virtuoso commits measured height -> clamp releases cleanly without shifting scrollTop.
    await act(async () => {
      estimatedHeight = 1865;
      scroller.style.height = '1865px';
      await Promise.resolve();
    });
    expect(scroller.style.maxHeight).toBe('');
    expect(top).toBe(1237);

    // 2. Overscan mounts a much taller row above the tail (1704px actual vs 210px estimate -> +1494px).
    await act(async () => {
      actualExtent = 3371;
      itemList.style.paddingTop = '210px';
      itemList.append(document.createElement('div'));
      await Promise.resolve();
    });
    expect(scroller.style.minHeight).toBe('3371px');
    expect(top).toBe(2743);

    // Virtuoso commits measured height -> clamp releases cleanly without shifting scrollTop.
    await act(async () => {
      estimatedHeight = 3371;
      scroller.style.height = '3371px';
      await Promise.resolve();
    });
    expect(scroller.style.minHeight).toBe('');
    expect(top).toBe(2743);

    // 3. When user is not following (scrolled up), item-list mutations do not clamp or yank scrollTop.
    act(() => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, bubbles: true }));
      top = 1200;
      viewport?.onScroll();
    });
    await act(async () => {
      actualExtent = 3600;
      itemList.style.paddingTop = '0px';
      itemList.append(document.createElement('div'));
      await Promise.resolve();
    });
    expect(scroller.style.minHeight).toBe('');
    expect(scroller.style.maxHeight).toBe('');
    expect(top).toBe(1200);
    unregister();
  });

  it('consumes reply space on a virtual text commit before measured list growth', async () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    const spacer = el.querySelector<HTMLDivElement>('[data-chat-reply-space]')!;
    let replyHeight = 0;
    let top = 400;
    Object.defineProperties(el, {
      clientHeight: { value: 600 },
      scrollHeight: { get: () => 1000 + replyHeight + (parseFloat(spacer.style.height) || 0) },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, el.scrollHeight - 600); } },
    });
    spacer.getBoundingClientRect = () => ({ top: 1000 + replyHeight } as DOMRect);
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.messageRenderKey === 'sent-user' ? { bottom: 1000 } as DOMRect : original.call(this);
    });
    act(() => viewport?.reserveReplySpace('sent-user'));
    act(() => root.render(<Harness messages={[...chatMessages, { role: 'user', renderKey: 'sent-user', content: [] }]} />));
    const unregister = registerChatVirtualScroll(el, { end: vi.fn(), reveal: () => false });
    const text = document.createTextNode('Short reply');
    el.firstElementChild!.append(text);
    await act(async () => {
      replyHeight = 27;
      text.data = 'The complete terminal reply';
      await Promise.resolve();
    });
    expect(spacer.style.height).toBe('33px');
    expect(top).toBe(460);
    unregister();
    vi.restoreAllMocks();
  });

  it.each([[600, 60], [800, 64], [200, 20]])('bounds reply space for a %ipx viewport to %ipx and preserves history', (height, budget) => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    const spacer = el.querySelector<HTMLDivElement>('[data-chat-reply-space]')!;
    let replyHeight = 0;
    let top = 1000 - height;
    Object.defineProperties(el, {
      clientHeight: { configurable: true, value: height },
      scrollHeight: { configurable: true, get: () => 1000 + replyHeight + (parseFloat(spacer.style.height) || 0) },
      scrollTop: { configurable: true, get: () => top, set: (value: number) => { top = Math.min(value, el.scrollHeight - el.clientHeight); } },
    });
    spacer.getBoundingClientRect = () => ({ top: 1000 + replyHeight } as DOMRect);
    act(() => viewport?.reserveReplySpace('sent-user'));
    const sent: Message = { role: 'user', renderKey: 'sent-user', content: [{ type: 'text', text: 'New question' }] };
    // The optimistic row is measured in the same layout pass as dispatch.
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.messageRenderKey === 'sent-user') return { bottom: 1000 } as DOMRect;
      return original.call(this);
    });
    act(() => root.render(<Harness messages={[...chatMessages, sent]} />));
    expect(spacer.style.height).toBe(`${budget}px`);
    expect(top).toBe(1000 - height + budget);

    replyHeight = 10;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(spacer.style.height).toBe(`${budget - 10}px`);
    expect(top).toBe(1000 - height + budget);
    // Repeated resize notifications and turn completion do not remove the unused space.
    act(() => observers.get(el.firstElementChild!)?.());
    expect(spacer.style.height).toBe(`${budget - 10}px`);

    top = 100;
    act(() => viewport?.onScroll());
    act(() => viewport?.reserveReplySpace('history-send'));
    replyHeight = 160;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(spacer.style.height).toBe(`${budget - 10}px`);
    expect(top).toBe(100);
    act(() => root.render(<Harness conversationId="session-2" />));
    expect(spacer.style.height).toBe('0px');
    vi.restoreAllMocks();
  });

  it.each(['nested wheel', 'natural-scroll upward wheel', 'disclosure', 'reading event'])(
    'resumes following on send at the bottom after a %s pauses it', (trigger) => {
      act(() => root.render(<Harness />));
      const el = container.firstElementChild as HTMLDivElement;
      const spacer = el.querySelector<HTMLDivElement>('[data-chat-reply-space]')!;
      let height = 1000;
      let top = 600;
      Object.defineProperties(el, {
        clientHeight: { value: 400 },
        scrollHeight: { get: () => height + (parseFloat(spacer.style.height) || 0) },
        scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, el.scrollHeight - 400)); } },
      });
      act(() => viewport?.scrollToBottom(false));
      if (trigger === 'disclosure') {
        const button = document.createElement('button');
        button.setAttribute('aria-expanded', 'false');
        el.firstElementChild!.append(button);
        act(() => button.click());
      } else if (trigger === 'reading event') {
        act(() => el.dispatchEvent(new Event('chat-scroll-reading')));
      } else {
        const wheel = new WheelEvent('wheel', {
          deltaY: -100, bubbles: true,
        });
        if (trigger === 'natural-scroll upward wheel') {
          Object.defineProperty(wheel, 'webkitDirectionInvertedFromDevice', { value: true });
        }
        // The outer viewport does not move when the gesture is consumed or hits its boundary.
        act(() => el.firstElementChild!.dispatchEvent(wheel));
      }
      expect(top).toBe(600);
      expect(viewport?.atBottom).toBe(true);

      act(() => viewport?.reserveReplySpace('next-send'));
      height = 1300;
      const sent: Message[] = [...chatMessages, {
        role: 'user', renderKey: 'next-send', timestamp: 2, content: [],
      }];
      act(() => root.render(<Harness messages={sent} streaming />));
      expect(parseFloat(spacer.style.height)).toBeGreaterThan(0);
      expect(top).toBe(el.scrollHeight - el.clientHeight);

      // Streamed text can grow without changing the message shell array.
      height = 1500;
      act(() => observers.get(el.firstElementChild!)?.());
      expect(top).toBe(el.scrollHeight - el.clientHeight);
      expect(viewport?.atBottom).toBe(true);

      act(() => {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }));
        top = 200;
        el.dispatchEvent(new Event('scroll'));
      });
      height = 1700;
      act(() => observers.get(el.firstElementChild!)?.());
      act(() => root.render(<Harness messages={sent} streaming={false} />));
      expect(top).toBe(200);
      expect(viewport?.atBottom).toBe(false);
    },
  );

  it.each([true, false])('preserves history on send with a prior scroll event: %s', (notifyScroll) => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    let top = 600;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 400); } },
    });
    act(() => viewport?.scrollToBottom(false));
    top = 200;
    if (notifyScroll) act(() => el.dispatchEvent(new Event('scroll')));
    act(() => viewport?.reserveReplySpace('history-send'));
    height = 1300;
    const sent: Message[] = [...chatMessages, { role: 'user', renderKey: 'history-send', content: [] }];
    act(() => root.render(<Harness messages={sent} streaming />));
    height = 1500;
    act(() => observers.get(el.firstElementChild!)?.());
    act(() => root.render(<Harness messages={sent} streaming={false} />));
    expect(el.querySelector<HTMLDivElement>('[data-chat-reply-space]')?.style.height).toBe('0px');
    expect(top).toBe(200);
    expect(viewport?.atBottom).toBe(false);
  });

  it('does not reserve space when a message is sent while reading history', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    Object.defineProperties(el, { clientHeight: { value: 400 }, scrollHeight: { value: 1000 } });
    el.scrollTop = 100;
    act(() => viewport?.onScroll());
    act(() => viewport?.reserveReplySpace('history-send'));
    act(() => root.render(<Harness messages={[...chatMessages, { role: 'user', renderKey: 'history-send', content: [] }]} />));
    expect(el.querySelector<HTMLDivElement>('[data-chat-reply-space]')?.style.height).toBe('0px');
    expect(el.scrollTop).toBe(100);
  });

  it('absorbs a small reply contraction after its initial space has been consumed', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    const spacer = el.querySelector<HTMLDivElement>('[data-chat-reply-space]')!;
    let replyHeight = 0;
    let top = 400;
    Object.defineProperties(el, {
      clientHeight: { value: 600 },
      scrollHeight: { get: () => 1000 + replyHeight + (parseFloat(spacer.style.height) || 0) },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, el.scrollHeight - 600); } },
    });
    spacer.getBoundingClientRect = () => ({ top: 1000 + replyHeight } as DOMRect);
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.messageRenderKey === 'sent-user' ? { bottom: 1000 } as DOMRect : original.call(this);
    });
    act(() => viewport?.reserveReplySpace('sent-user'));
    act(() => root.render(<Harness messages={[...chatMessages, { role: 'user', renderKey: 'sent-user', content: [] }]} />));
    replyHeight = 100;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(spacer.style.height).toBe('0px');
    const before = top;
    replyHeight = 80;
    top = Math.min(top, el.scrollHeight - el.clientHeight);
    act(() => observers.get(el.firstElementChild!)?.());
    expect(spacer.style.height).toBe('20px');
    expect(top).toBe(before);
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(before);
    replyHeight = 0;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(spacer.style.height).toBe('60px');
    top = 100;
    act(() => viewport?.onScroll());
    replyHeight = 200;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(spacer.style.height).toBe('60px');
    expect(top).toBe(100);
    vi.restoreAllMocks();
  });

  it('follows same-row terminal growth before the queued resize notification', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    let top = 600;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 400); } },
    });
    act(() => viewport?.scrollToBottom(false));
    height = 1027;
    act(() => root.render(<Harness messages={chatMessages.map(message => ({ ...message, content: [{ type: 'text', text: 'Final burst' }] }))} />));
    expect(top).toBe(627);
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(627);
  });

  it('remeasures completion when the message shell array stays stable', () => {
    act(() => root.render(<Harness streaming />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    let top = 600;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, height - 400); } },
    });
    act(() => viewport?.scrollToBottom(false));
    height = 1027;
    act(() => root.render(<Harness streaming={false} />));
    expect(top).toBe(627);
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(627);
  });


  it('follows content growth before paint and respects the next real user scroll', () => {

    act(() => root.render(<Harness />));

    const scrollElement = container.firstElementChild as HTMLDivElement;
    let scrollHeight = 1000;
    const clientHeight = 400;
    let scrollTop = 600;
    Object.defineProperties(scrollElement, {
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight));
        },
      },
    });

    scrollHeight = 1080;
    act(() => resizeCallback?.([], resizeObserver!));
    expect(scrollTop).toBe(680);

    act(() => viewport?.scrollToBottom(false));
    act(() => {
      scrollTop = 400;
      scrollElement.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(viewport?.atBottom).toBe(false);

    scrollHeight = 1160;
    act(() => resizeCallback?.([], resizeObserver!));
    expect(scrollTop).toBe(400);
  });

  it('keeps following when a layout scroll event arrives before the resize frame', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    let top = 600;
    Object.defineProperties(el, {
      clientHeight: { get: () => 400 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 400)); },
      },
    });
    act(() => observers.get(el.firstElementChild!)?.());
    // Streaming grows an existing row while a previous layout scroll is still queued.
    height = 1200;
    act(() => el.dispatchEvent(new Event('scroll', { bubbles: true })));
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(800);
    expect(viewport?.atBottom).toBe(true);

    // Explicit reading intent takes priority even if it coincides with growth.
    height = 1400;
    act(() => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })));
    top = 500;
    act(() => el.dispatchEvent(new Event('scroll', { bubbles: true })));
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(500);
  });

  it('does not issue another bottom scroll when the completed reply shrinks', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    let top = 600;
    let scrollWrites = 0;
    Object.defineProperties(el, {
      clientHeight: { get: () => 400 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          scrollWrites += 1;
          top = Math.max(0, Math.min(value, height - 400));
        },
      },
    });

    act(() => observers.get(el.firstElementChild!)?.());
    height = 1100;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(700);

    scrollWrites = 0;
    height = 1050;
    top = Math.min(top, height - 400);
    act(() => observers.get(el.firstElementChild!)?.());
    expect(scrollWrites).toBe(0);
    expect(top).toBe(650);
    expect(viewport?.atBottom).toBe(true);
  });

  it('keeps the button hidden for upward gestures when content fits and continues following growth', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 400;
    let top = 0;
    Object.defineProperties(el, {
      clientHeight: { get: () => 600 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 600)); },
      },
    });
    act(() => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })));
    expect(viewport?.atBottom).toBe(true);
    act(() => {
      el.dispatchEvent(new TouchEvent('touchstart', { touches: [{ clientY: 100 } as Touch] }));
      el.dispatchEvent(new TouchEvent('touchmove', { touches: [{ clientY: 150 } as Touch] }));
    });
    expect(viewport?.atBottom).toBe(true);
    height = 1000;
    act(() => resizeCallback?.([], resizeObserver!));
    expect(top).toBe(400);
    expect(viewport?.atBottom).toBe(true);
  });

  it('compensates a history prepend once and keeps the viewport away from the tail', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1600;
    let top = 80;
    Object.defineProperties(el, {
      clientHeight: { get: () => 600 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 600)); },
      },
    });
    act(() => el.dispatchEvent(new Event('scroll')));
    act(() => root.render(<Harness messages={[...chatMessages]} />));
    height += 800;
    const prepended: Message[] = [
      { role: 'user', timestamp: 0, content: [{ type: 'text', text: 'Older question' }] },
      ...chatMessages,
    ];
    act(() => root.render(<Harness messages={prepended} />));
    expect(top).toBe(880);
    act(() => observers.get(el.firstElementChild!)?.());
    act(() => root.render(<Harness messages={prepended} />));
    expect(top).toBe(880);
    expect(viewport?.atBottom).toBe(false);
  });

  it('does not treat cloned history plus a new send as a history prepend', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1600;
    let top = 300;
    Object.defineProperties(el, {
      clientHeight: { get: () => 600 },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = value; } },
    });
    act(() => el.dispatchEvent(new Event('scroll')));
    act(() => root.render(<Harness messages={structuredClone(chatMessages)} />));
    height += 200;
    act(() => root.render(<Harness messages={[
      ...structuredClone(chatMessages),
      { role: 'user', timestamp: 2, content: [{ type: 'text', text: 'New question' }] },
    ]} />));
    expect(top).toBe(300);
    expect(viewport?.atBottom).toBe(false);
  });

  it('shows the button only after moving beyond the bottom threshold', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { value: 1000 },
    });
    el.scrollTop = 600;
    act(() => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 })));
    expect(viewport?.atBottom).toBe(true);
    for (const [top, near] of [[580, true], [500, false], [600, true]] as const) {
      act(() => {
        el.scrollTop = top;
        el.dispatchEvent(new Event('scroll'));
      });
      expect(viewport?.atBottom).toBe(near);
    }
  });

  it.each(['content collapse', 'viewport expansion'])('hides the button after %s without a scroll event', (change) => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    let clientHeight = 400;
    Object.defineProperties(el, {
      clientHeight: { get: () => clientHeight },
      scrollHeight: { get: () => height },
    });
    act(() => {
      el.scrollTop = 0;
      el.dispatchEvent(new Event('scroll'));
    });
    expect(viewport?.atBottom).toBe(false);
    if (change === 'content collapse') height = 400;
    else clientHeight = 1000;
    const resizedElement = change === 'content collapse' ? el.firstElementChild! : el;
    act(() => observers.get(resizedElement)?.());
    expect(viewport?.atBottom).toBe(true);
  });

  it('preserves history through sending, streamed replies, and composer or keyboard resizing', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1600;
    let viewportHeight = 600;
    let top = 500;
    Object.defineProperties(el, {
      clientHeight: { get: () => viewportHeight },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - viewportHeight)); },
      },
    });
    act(() => el.dispatchEvent(new Event('scroll')));
    const sent: Message[] = [...chatMessages, {
      role: 'user', content: [{ type: 'text', text: 'Follow-up while reading' }], timestamp: 2,
    }];
    act(() => root.render(<Harness messages={sent} />));
    expect(top).toBe(500);
    for (const size of [300, 260, 600]) {
      viewportHeight = size;
      act(() => observers.get(el)?.());
      expect(top).toBe(500);
      expect(viewport?.atBottom).toBe(false);
    }
    act(() => root.render(<Harness messages={[...sent, {
      role: 'assistant', content: [{ type: 'text', text: 'Reply' }], timestamp: 3,
    }]} />));
    height = 2000;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(500);
    act(() => viewport?.scrollToBottom(false));
    expect(top).toBe(1400);
    height = 2100;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(1500);
  });

  it('does not resume following when keyboard dismissal temporarily exposes the bottom', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let viewportHeight = 300;
    let height = 1000;
    let top = 400;
    Object.defineProperties(el, {
      clientHeight: { get: () => viewportHeight },
      scrollHeight: { get: () => height },
      scrollTop: { get: () => top, set: (value: number) => { top = value; } },
    });
    act(() => el.dispatchEvent(new Event('scroll')));
    viewportHeight = 600;
    act(() => observers.get(el)?.());
    expect(viewport?.atBottom).toBe(true);
    viewportHeight = 300;
    act(() => observers.get(el)?.());
    height = 1100;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(400);
    expect(viewport?.atBottom).toBe(false);
  });

  it('pauses tail following before a virtual search jump changes measured height', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1000;
    Object.defineProperties(el, { clientHeight: { value: 400 }, scrollHeight: { get: () => height } });
    el.scrollTop = 600;
    act(() => viewport?.scrollToBottom(false));
    act(() => el.dispatchEvent(new Event('chat-scroll-reading')));
    height = 1200;
    el.scrollTop = 120;
    act(() => el.dispatchEvent(new Event('scroll', { bubbles: true })));
    act(() => resizeCallback?.([], resizeObserver!));
    expect(el.scrollTop).toBe(120);
    expect(viewport?.atBottom).toBe(false);
  });

  it('does not yank back to the tail when scrolling upward within the bottom threshold while virtual rows measure', async () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 2000;
    let top = 1600;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 400)); },
      },
    });
    const seek = vi.fn();
    const unregister = registerChatVirtualScroll(el, { end: seek, reveal: () => false });
    const scroller = document.createElement('div');
    scroller.dataset.virtuosoScroller = 'true';
    el.firstElementChild!.append(scroller);

    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(1600);
    seek.mockClear();

    // Step 1: gentle upward wheel within the 96px near-bottom threshold (e.g. macOS trackpad).
    const wheel = new WheelEvent('wheel', { deltaY: -24, bubbles: true });
    Object.defineProperty(wheel, 'webkitDirectionInvertedFromDevice', { value: true });
    act(() => {
      el.dispatchEvent(wheel);
      top = 1576;
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(viewport?.atBottom).toBe(true);

    // Step 2: Virtuoso mounts/measures an older row above and adjusts scroller height + upward compensation.
    await act(async () => {
      height = 2140;
      top = 1716; // +140px compensation keeps distanceFromBottom at 24px
      scroller.style.height = '2140px';
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
      await Promise.resolve();
    });
    expect(top).toBe(1716);
    expect(seek).not.toHaveBeenCalled();

    // Step 3: scrolling further up past 96px on a frame where height also changes stays at the user's position.
    await act(async () => {
      height = 2260;
      top = 1560;
      scroller.style.height = '2260px';
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
      await Promise.resolve();
    });
    expect(top).toBe(1560);
    expect(viewport?.atBottom).toBe(false);

    // Step 4: scrolling back down to the tail resumes auto-following.
    await act(async () => {
      top = 1860;
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      height = 2320;
      scroller.style.height = '2320px';
      await Promise.resolve();
    });
    expect(top).toBe(1920);
    unregister();
  });

  it('pauses tail following on upward scroll even when layout height changes without a prior wheel event', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 1600;
    let top = 1200;
    Object.defineProperties(el, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 400)); },
      },
    });
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(1200);

    // User scrolls up at the same tick a late media element grows scrollHeight.
    height = 1626;
    top = 1050;
    act(() => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
    });
    expect(top).toBe(1050);
    expect(viewport?.atBottom).toBe(false);
  });

  it('keeps following when tool-log collapse clamps scrollTop right before regrowth, while respecting real upward wheel', () => {
    act(() => root.render(<Harness streaming />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 5800;
    let top = 5100;
    Object.defineProperties(el, {
      clientHeight: { get: () => 700 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 700)); },
      },
    });
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(5100);

    // Stream completes and tool log collapses (-1500px), clamping scrollTop to 3600.
    height = 4300;
    top = 3600;
    act(() => root.render(<Harness streaming={false} />));

    // Before the queued clamp scroll event runs, actions/older rows grow scrollHeight back to 4900.
    height = 4900;
    act(() => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
    });
    expect(top).toBe(4200);
    expect(viewport?.atBottom).toBe(true);

    // A genuine upward wheel gesture right after collapse still pauses following immediately.
    act(() => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      top = 3500;
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    height = 5100;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(3500);
    expect(viewport?.atBottom).toBe(false);
  });

  it('re-pins to the bottom when a tool-log shrink dips and partially regrows below the prior height', () => {
    act(() => root.render(<Harness streaming />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 5800;
    let top = 5100;
    Object.defineProperties(el, {
      clientHeight: { get: () => 700 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 700)); },
      },
    });
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(5100);

    // Stream completes; height dips to 4200 (clamping top to 3500) then bounces to 4500 (net shrink vs 5800)
    // before the queued scroll event and ResizeObserver run.
    act(() => root.render(<Harness streaming={false} />));
    height = 4500;
    top = 3500;
    act(() => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
    });
    expect(top).toBe(3800);
    expect(viewport?.atBottom).toBe(true);
  });

  it('keeps following when virtual scrolling mounts mid-conversation with a smaller initial estimate', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 9000;
    let top = 8300;
    Object.defineProperties(el, {
      clientHeight: { get: () => 700 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 700)); },
      },
    });
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(8300);

    // VirtualMessageRows mounts with estimated height 2520, clamping scrollTop to 1820.
    const unregister = registerChatVirtualScroll(el, { end: vi.fn(), reveal: () => false });
    height = 2520;
    top = 1820;
    act(() => notifyChatVirtualScrollMounted(el));

    // Virtuoso measures the real heights back to 9000 as the clamp scroll event arrives.
    height = 9000;
    act(() => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
    });
    expect(top).toBe(8300);
    expect(viewport?.atBottom).toBe(true);
    unregister();
  });

  it('does not snap back to a stale reading anchor when resize fires before the scroll anchor frame', () => {
    const messages: Message[] = [
      { role: 'user', renderKey: 'row-1', timestamp: 1, content: [{ type: 'text', text: 'Earlier' }] },
      { role: 'assistant', renderKey: 'row-2', timestamp: 2, content: [{ type: 'text', text: 'Middle' }] },
      { role: 'user', renderKey: 'row-3', timestamp: 3, content: [{ type: 'text', text: 'Latest' }] },
    ];
    act(() => root.render(<Harness messages={messages} />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 2400;
    let top = 1700;
    Object.defineProperties(el, {
      clientHeight: { get: () => 700 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 700)); },
      },
    });
    el.getBoundingClientRect = () => new DOMRect(0, 0, 700, 700);
    const rowTops: Record<string, number> = { 'row-1': 100, 'row-2': 800, 'row-3': 1600 };
    for (const row of el.querySelectorAll<HTMLElement>('[data-chat-message-row]')) {
      const key = row.dataset.messageRenderKey!;
      row.getBoundingClientRect = () => new DOMRect(0, rowTops[key] - top, 700, 300);
    }

    // Step 1: Scroll up to row-1 and flush frames so readingAnchorRef locks onto row-1.
    top = 80;
    act(() => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
    });
    expect(top).toBe(80);

    // Step 2: Scroll down to row-2 (still !near). A resize arrives before the anchor refresh frame.
    top = 780;
    act(() => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      height = 2460;
      observers.get(el.firstElementChild!)?.();
    });
    expect(top).toBe(780);
  });

  it('refreshes stale reading anchors when a collapse lands inside the near-bottom threshold without following', () => {
    const messages: Message[] = [
      { role: 'user', renderKey: 'row-1', timestamp: 1, content: [{ type: 'text', text: 'Earlier' }] },
      { role: 'assistant', renderKey: 'row-2', timestamp: 2, content: [{ type: 'text', text: 'Latest' }] },
    ];
    act(() => root.render(<Harness messages={messages} />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 2400;
    let top = 1700;
    Object.defineProperties(el, {
      clientHeight: { get: () => 700 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 700)); },
      },
    });
    el.getBoundingClientRect = () => new DOMRect(0, 0, 700, 700);
    const rowTops: Record<string, number> = { 'row-1': 100, 'row-2': 1000 };
    for (const row of el.querySelectorAll<HTMLElement>('[data-chat-message-row]')) {
      const key = row.dataset.messageRenderKey!;
      row.getBoundingClientRect = () => new DOMRect(0, rowTops[key] - top, 700, 300);
    }

    // Step 1: User scrolls up to row-1 -> readingAnchorRef records row-1 at offset 20.
    top = 80;
    act(() => {
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
      observers.get(el.firstElementChild!)?.();
    });

    // Step 2: Tool log collapses while user moved near the bottom without triggering scrolledDown.
    height = 1700;
    top = 950; // distFromBottom = 50 (near = true)
    // Simulate a non-downward near-bottom stop (e.g. collapse clamp or slight upward nudge).
    act(() => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true }));
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });

    // Step 3: Composer dock resize triggers onResize; must NOT jump back to row-1 (top=80).
    height = 1740;
    act(() => observers.get(el.firstElementChild!)?.());
    expect(top).toBe(950);
  });

  it('exposes following=false on upward scroll inside the near-bottom threshold and syncs virtual reading anchor hooks', () => {
    act(() => root.render(<Harness />));
    const el = container.firstElementChild as HTMLDivElement;
    let height = 2400;
    let top = 1800;
    Object.defineProperties(el, {
      clientHeight: { value: 600 },
      scrollHeight: { get: () => height },
      scrollTop: {
        get: () => top,
        set: (value: number) => { top = Math.max(0, Math.min(value, height - 600)); },
      },
    });
    const setFollowing = vi.fn();
    const onViewportScroll = vi.fn();
    const unregister = registerChatVirtualScroll(el, {
      end: vi.fn(),
      reveal: () => false,
      setFollowing,
      onViewportScroll,
    });

    expect(viewport?.following).toBe(true);
    expect(viewport?.atBottom).toBe(true);

    // Scroll up 32px (still inside the 96px atBottom threshold).
    act(() => {
      el.dispatchEvent(new WheelEvent('wheel', { deltaY: -32, bubbles: true }));
      top = 1768;
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(viewport?.atBottom).toBe(true);
    expect(viewport?.following).toBe(false);
    expect(setFollowing).toHaveBeenCalledWith(false);
    expect(onViewportScroll).toHaveBeenCalled();

    // Scroll back down to bottom resumes following and notifies the virtual anchor.
    act(() => {
      top = 1800;
      el.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    expect(viewport?.following).toBe(true);
    expect(setFollowing).toHaveBeenLastCalledWith(true);
    unregister();
  });

});
