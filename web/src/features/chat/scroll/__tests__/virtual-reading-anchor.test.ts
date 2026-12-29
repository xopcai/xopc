// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createVirtualReadingAnchor } from '../virtual-reading-anchor';

interface MockRow {
  key: string;
  el: HTMLDivElement;
  docTop: number;
  height: number;
  separatorHeight: number;
}

describe('createVirtualReadingAnchor', () => {
  let parent: HTMLDivElement;
  let scroller: HTMLDivElement;
  let itemList: HTMLDivElement;
  let scrollTop: number;
  let scrollHeight: number;
  let clientHeight: number;
  let rows: MockRow[];
  let resizeCallbacks: Array<() => void>;
  let rafQueue: FrameRequestCallback[];

  const createRow = (key: string, docTop: number, height: number, separatorHeight = 0): MockRow => {
    const el = document.createElement('div');
    el.setAttribute('data-chat-message-row', '');
    el.dataset.messageRenderKey = key;
    const bubble = document.createElement('div');
    if (separatorHeight > 0) {
      const sep = document.createElement('div');
      sep.setAttribute('data-chat-time-separator', '');
      el.append(sep, bubble);
    } else {
      el.append(bubble);
    }
    const row: MockRow = { key, el, docTop, height, separatorHeight };
    el.getBoundingClientRect = () => new DOMRect(0, row.docTop - scrollTop, 700, row.height);
    bubble.getBoundingClientRect = () => new DOMRect(
      0,
      row.docTop + row.separatorHeight - scrollTop,
      700,
      row.height - row.separatorHeight,
    );
    itemList.append(el);
    return row;
  };

  const screenContentTop = (row: MockRow) => row.docTop + row.separatorHeight - scrollTop;

  const triggerResize = () => {
    for (const cb of [...resizeCallbacks]) cb();
  };

  const flushMicrotasks = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  beforeEach(() => {
    scrollTop = 0;
    scrollHeight = 5000;
    clientHeight = 600;
    rows = [];
    resizeCallbacks = [];
    rafQueue = [];

    class ResizeObserverMock implements ResizeObserver {
      constructor(private callback: ResizeObserverCallback) {}
      observe() {
        resizeCallbacks.push(() => this.callback([], this));
      }
      unobserve() {}
      disconnect() {}
    }

    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => rafQueue.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => {});

    parent = document.createElement('div');
    scroller = document.createElement('div');
    scroller.dataset.virtuosoScroller = 'true';
    itemList = document.createElement('div');
    itemList.dataset.testid = 'virtuoso-item-list';
    scroller.append(itemList);
    parent.append(scroller);
    document.body.append(parent);

    parent.getBoundingClientRect = () => new DOMRect(0, 0, 700, clientHeight);
    Object.defineProperties(parent, {
      clientHeight: { configurable: true, get: () => clientHeight },
      scrollHeight: { configurable: true, get: () => scrollHeight },
      scrollTop: {
        configurable: true,
        get: () => scrollTop,
        set: (value: number) => {
          scrollTop = Math.max(0, Math.min(value, Math.max(0, scrollHeight - clientHeight)));
        },
      },
    });
    parent.scrollBy = (options?: ScrollToOptions | number, y?: number) => {
      const delta = typeof options === 'number' ? (y ?? 0) : (options?.top ?? 0);
      parent.scrollTop = parent.scrollTop + delta;
    };
  });

  afterEach(() => {
    parent.remove();
    vi.unstubAllGlobals();
  });

  it('absorbs unmeasured row expansion above viewport when Virtuoso skips compensation (isAtBottom false positive / item 0 mounted)', async () => {
    scrollHeight = 5200;
    scrollTop = 4400; // Near bottom (within ~200px dock padding where Virtuoso thinks isAtBottom === true)
    rows = [
      createRow('msg-27', 3800, 300),
      createRow('msg-28', 4150, 300),
      createRow('msg-29', 4500, 400),
    ];

    const adjusted = vi.fn();
    const anchor = createVirtualReadingAnchor(parent, { onScrollAdjusted: adjusted });
    anchor.setFollowing(false);

    // User scrolls up 40px.
    scrollTop = 4360;
    anchor.onViewportScroll();
    const beforeScreenTop = screenContentTop(rows[2]); // 4500 - 4360 = 140

    // Unmeasured row above mounts and expands +1290px; Virtuoso skips scrollBy.
    scrollHeight += 1290;
    for (const row of rows) row.docTop += 1290;
    scroller.style.height = `${scrollHeight}px`;
    await flushMicrotasks();

    expect(scrollTop).toBe(5650);
    expect(screenContentTop(rows[2])).toBe(beforeScreenTop);
    expect(adjusted).toHaveBeenCalledWith(1290);
    anchor.dispose();
  });

  it('finishes upward compensation after temporary bottom clamping before Virtuoso commits scroller height', async () => {
    scrollHeight = 5200;
    scrollTop = 4560; // Only 40px above maxScrollTop (4600)
    rows = [
      createRow('msg-28', 4200, 300),
      createRow('msg-29', 4600, 400),
    ];

    const anchor = createVirtualReadingAnchor(parent);
    anchor.setFollowing(false);

    // Overflowing child expands +1290px, but scrollHeight temporarily only grows +1090px
    // until Virtuoso updates scroller.style.height (simulating missing paddingBottom overflow).
    scrollHeight = 5200 + 1090;
    for (const row of rows) row.docTop += 1290;
    triggerResize();
    expect(scrollTop).toBe(5690); // Clamped 200px short of 5850

    // Virtuoso commits full scroller height (+200px more); residual 200px finishes before paint.
    scrollHeight = 5200 + 1290;
    scroller.style.height = `${scrollHeight}px`;
    await flushMicrotasks();
    expect(scrollTop).toBe(5850);
    expect(screenContentTop(rows[1])).toBe(40);
    anchor.dispose();
  });

  it('absorbs delayed async height growth above viewport long after scrolling stopped (>50ms)', () => {
    scrollHeight = 6000;
    scrollTop = 2000;
    rows = [
      createRow('msg-5', 1400, 400),
      createRow('msg-6', 2080, 300),
    ];

    const anchor = createVirtualReadingAnchor(parent);
    anchor.setFollowing(false);
    expect(screenContentTop(rows[1])).toBe(80);

    // An image or Mermaid diagram inside msg-5 loads asynchronously and adds +600px.
    scrollHeight += 600;
    rows[0].height += 600;
    rows[1].docTop += 600;
    triggerResize();

    expect(scrollTop).toBe(2600);
    expect(screenContentTop(rows[1])).toBe(80);
    anchor.dispose();
  });

  it('does not double-compensate when Virtuoso already applies exact scrollBy', async () => {
    scrollHeight = 6000;
    scrollTop = 2000;
    rows = [
      createRow('msg-10', 2100, 300),
    ];

    const adjusted = vi.fn();
    const anchor = createVirtualReadingAnchor(parent, { onScrollAdjusted: adjusted });
    anchor.setFollowing(false);

    // Row above grows +1290px AND Virtuoso compensates +1290px via scrollBy.
    scrollHeight += 1290;
    rows[0].docTop += 1290;
    parent.scrollBy({ behavior: 'auto', top: 1290 });
    scroller.style.height = `${scrollHeight}px`;
    await flushMicrotasks();

    expect(scrollTop).toBe(3290);
    expect(screenContentTop(rows[0])).toBe(100);
    expect(adjusted).not.toHaveBeenCalled();
    anchor.dispose();
  });

  it('undoes wrongful negative scrollBy when a row BELOW the viewport shrinks while scrolling up', async () => {
    scrollHeight = 6000;
    scrollTop = 3000;
    rows = [
      createRow('msg-12', 3080, 300),
      createRow('msg-13', 3450, 1200),
    ];

    const anchor = createVirtualReadingAnchor(parent);
    anchor.setFollowing(false);
    expect(screenContentTop(rows[0])).toBe(80);

    // User scrolls up -40px.
    scrollTop = 2960;
    anchor.onViewportScroll();
    expect(screenContentTop(rows[0])).toBe(120);

    // msg-13 BELOW msg-12 shrinks by -1000px; Virtuoso wrongly calls scrollBy(-1000).
    scrollHeight -= 1000;
    rows[1].height -= 1000;
    parent.scrollBy({ behavior: 'auto', top: -1000 });
    expect(scrollTop).toBe(1960);

    // Microtask reconciliation immediately restores the wrongful upward jump.
    await flushMicrotasks();
    expect(scrollTop).toBe(2960);
    expect(screenContentTop(rows[0])).toBe(120);
    anchor.dispose();
  });

  it('keeps the reading line anchored across history prepend even during continuous upward trackpad scrolling and time-separator removal', async () => {
    scrollHeight = 4000;
    scrollTop = 800;
    rows = [
      createRow('msg-0', 850, 356, 56), // Has leading 56px time separator
      createRow('msg-1', 1240, 300),
    ];

    const anchor = createVirtualReadingAnchor(parent);
    anchor.setFollowing(false);
    const initialBubbleTop = screenContentTop(rows[0]); // 850 + 56 - 800 = 106

    // History prepend arrives: 20 older rows add +3200px above msg-0, and msg-0's 56px time separator disappears.
    // Meanwhile Virtuoso under-estimates via lastSize (scrollBy +1000) AND user continues scrolling up -35px.
    scrollHeight += 3200 - 56;
    rows[0].docTop += 3200;
    rows[0].separatorHeight = 0;
    rows[0].height -= 56;
    rows[1].docTop += 3200 - 56;
    parent.scrollBy({ top: 1000 });
    scrollTop -= 35; // Continuous upward trackpad inertia

    anchor.onPrepend();
    await flushMicrotasks();

    // Net scrollTop: 800 + (3200 - 56) - 35 = 3909 -> bubble moved down exactly +35px from user scroll.
    expect(scrollTop).toBe(3909);
    expect(screenContentTop(rows[0])).toBe(initialBubbleTop + 35);
    anchor.dispose();
  });

  it('self-heals without double-shrinking if reconcile runs before Virtuoso ResizeObserver calls scrollBy', async () => {
    scrollHeight = 6000;
    scrollTop = 2000;
    rows = [createRow('msg-10', 2100, 300)];

    const anchor = createVirtualReadingAnchor(parent);
    anchor.setFollowing(false);

    // Row above shrinks -150px; our MutationObserver/reconcile runs BEFORE Virtuoso's ResizeObserver.
    scrollHeight -= 150;
    rows[0].docTop -= 150;
    anchor.reconcile();
    expect(scrollTop).toBe(1850);

    // 1us later Virtuoso's ResizeObserver also calls scrollBy(-150).
    parent.scrollBy({ behavior: 'auto', top: -150 });
    expect(scrollTop).toBe(1700);

    // Microtask undoes the duplicate -150px immediately.
    await flushMicrotasks();
    expect(scrollTop).toBe(1850);
    expect(screenContentTop(rows[0])).toBe(100);
    anchor.dispose();
  });

  it('keeps a locked disclosure row anchored at its own top when expanding', () => {
    scrollHeight = 5000;
    scrollTop = 1000;
    rows = [
      createRow('msg-1', 700, 600), // Partially scrolled above viewport top
      createRow('msg-2', 1350, 300),
    ];

    const anchor = createVirtualReadingAnchor(parent);
    anchor.setFollowing(false);

    // User clicks a disclosure inside msg-1 -> lock onto msg-1 so it expands downward.
    anchor.lockRow(rows[0].el);
    scrollHeight += 400;
    rows[0].height += 400;
    rows[1].docTop += 400;
    triggerResize();

    expect(scrollTop).toBe(1000);
    expect(screenContentTop(rows[0])).toBe(-300);
    anchor.dispose();
  });

  it('anchors the tall row filling the reading zone rather than a row peeking behind the bottom composer dock', () => {
    scrollHeight = 5000;
    scrollTop = 1000;
    // msg-1 fills most of the 600px viewport (y = -200..520); msg-2 only peeks at y = 550 (behind composer dock).
    rows = [
      createRow('msg-1', 800, 720),
      createRow('msg-2', 1550, 300),
    ];

    const anchor = createVirtualReadingAnchor(parent);
    anchor.setFollowing(false);

    // msg-1 grows at its bottom (e.g. streaming or expanding content) -> must NOT pull msg-1 upward.
    scrollHeight += 240;
    rows[0].height += 240;
    rows[1].docTop += 240;
    triggerResize();

    expect(scrollTop).toBe(1000);
    expect(screenContentTop(rows[0])).toBe(-200);
    anchor.dispose();
  });

  it('restores original parent.scrollBy on dispose and stays idle while following tail', async () => {
    const originalScrollBy = parent.scrollBy;
    scrollHeight = 5000;
    scrollTop = 4400;
    rows = [createRow('msg-29', 4500, 400)];

    const anchor = createVirtualReadingAnchor(parent);
    // While following (default true), layout growth does not adjust scrollTop.
    scrollHeight += 500;
    rows[0].docTop += 500;
    triggerResize();
    await flushMicrotasks();
    expect(scrollTop).toBe(4400);

    anchor.dispose();
    expect(parent.scrollBy).toBe(originalScrollBy);
  });
});
