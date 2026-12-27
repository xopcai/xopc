// @vitest-environment jsdom
import { act, createRef, useImperativeHandle, type ComponentType, type ReactNode, type Ref } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT, chatVirtualScroll } from '@/features/chat/scroll/chat-virtual-scroll';
import { VirtualMessageRows, type MessageRowDescriptor } from '../virtual-message-rows';

const state = vi.hoisted((): {
  viewport: unknown;
  heights?: number[];
  initialCount?: number;
  measured?: boolean;
  scrollToIndex: ReturnType<typeof vi.fn>;
  renderItemIndex?: boolean;
} => ({ viewport: undefined, scrollToIndex: vi.fn() }));
vi.mock('react-virtuoso', () => ({ Virtuoso: (props: {
  ref?: Ref<{ scrollToIndex: ReturnType<typeof vi.fn> }>;
  firstItemIndex?: number;
  style: { height: number };
  initialItemCount: number;
  components: { List?: ComponentType<{ children: ReactNode; context: object; style: { paddingBottom: number } }> };
  context: object;
  defaultItemHeight?: number;
  heightEstimates?: number[];
  increaseViewportBy: unknown;
  data: MessageRowDescriptor[];
  itemContent: (index: number, row: MessageRowDescriptor) => ReactNode;
}) => {
  useImperativeHandle(props.ref, () => ({ scrollToIndex: state.scrollToIndex }), []);
  state.viewport = props.increaseViewportBy;
  state.initialCount = props.initialItemCount;
  state.heights = props.heightEstimates;
  if (props.heightEstimates) {
    expect(props.defaultItemHeight).toBeUndefined();
    expect(props.style.height).toBe(props.heightEstimates.reduce((sum, item) => sum + item, 0));
  } else expect(props.style.height).toBe(props.data.length * (props.defaultItemHeight ?? 0));
  const first = props.firstItemIndex ?? 0;
  const items = props.data.map((row, index) => (
    <div key={row.key} data-item-index={state.renderItemIndex ? first + index : undefined}>
      {props.itemContent(index, row)}
    </div>
  ));
  const List = props.components.List;
  return List ? <List context={props.context} style={{ paddingBottom: state.measured ? 0 : props.style.height }}>
    {items}
  </List> : <>{items}</>;
} }));

describe('virtual history interaction window', () => {
  let root: ReturnType<typeof createRoot>;
  let container: HTMLDivElement;
  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    state.measured = false;
    state.renderItemIndex = false;
    state.scrollToIndex.mockReset();
    container = document.createElement('div'); document.body.append(container);
    root = createRoot(container);
    const scrollRef = createRef<HTMLDivElement>(); scrollRef.current = container;
    act(() => root.render(<VirtualMessageRows rows={[
      { key: 'row', index: 0, aliases: [] },
      { key: 'media', index: 1, aliases: [], compactTop: true },
      { key: 'next', index: 2, aliases: [] },
    ]} scrollRef={scrollRef} footer={null} renderRow={row => row.index === 0
      ? <div data-chat-message-row><button type="button">Preview</button><p>Selectable history</p></div>
      : <div data-row-key={row.key} />} />));
  });
  afterEach(() => { act(() => root.unmount()); window.getSelection()?.removeAllRanges(); container.remove(); });

  it('mounts history when the scroll parent attaches in the same commit', () => {
    const scrollRef = createRef<HTMLDivElement>();
    act(() => root.render(<div ref={scrollRef}>
      <VirtualMessageRows rows={[{ key: 'a', index: 0, aliases: [] }]} scrollRef={scrollRef}
        footer={null} renderRow={() => <p>History ready</p>} />
    </div>));
    expect(scrollRef.current?.textContent).toBe('History ready');
  });

  it('seeds a tall last row only on mount and retains the measurement model across appends', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = container;
    const renderList = (rows: MessageRowDescriptor[]) => act(() => root.render(
      <VirtualMessageRows key="tall" rows={rows} scrollRef={scrollRef} footer={null} renderRow={row => row.key} />,
    ));
    const rows = [
      { key: 'question', index: 0, aliases: [] },
      { key: 'answer', index: 1, aliases: [], longAnswer: true },
    ];
    renderList(rows);
    const initial = state.heights;
    expect(initial).toEqual([210, 1200]);
    expect(state.viewport).toEqual({ top: 0, bottom: 160 });
    renderList([...rows, { key: 'next', index: 2, aliases: [] }]);
    expect(state.heights).toBe(initial);
  });

  it('mounts only the last unmeasured message and retains it when the full range fits', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = container;
    const rows = Array.from({ length: 36 }, (_, index) => ({
      key: String(index), index, aliases: [], longAnswer: index === 35,
    }));
    const renderRow = vi.fn((row: MessageRowDescriptor) => <p>{row.key}</p>);
    const renderList = () => act(() => root.render(
      <VirtualMessageRows key="seeded" rows={rows} scrollRef={scrollRef} footer={null} renderRow={renderRow} />,
    ));
    renderList();
    expect(state.initialCount).toBe(36);
    expect(renderRow).toHaveBeenCalledExactlyOnceWith(rows[35]);
    const first = container.querySelector('p');
    expect(first?.textContent).toBe('35');
    expect(container.firstElementChild?.getAttribute('style')).toContain('padding-top: 7350px');
    state.measured = true;
    renderList();
    const measured = container.querySelectorAll('p');
    expect(measured).toHaveLength(36);
    expect(measured[35]).toBe(first);
  });

  it('mounts a bounded tail for a short answer with collapsed tools and releases it on append', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = container;
    const rows = Array.from({ length: 12 }, (_, index) => ({
      key: String(index), index, aliases: [], toolAnswer: index === 11,
    }));
    const renderList = (data: MessageRowDescriptor[]) => act(() => root.render(
      <VirtualMessageRows key="tools" rows={data} scrollRef={scrollRef} footer={null}
        renderRow={row => <p>{row.key}</p>} />,
    ));
    renderList(rows);
    expect(state.heights).toBeUndefined();
    expect([...container.querySelectorAll('p')].map(row => row.textContent)).toEqual(['6', '7', '8', '9', '10', '11']);
    const tail = container.querySelectorAll('p')[5];
    renderList([...rows, { key: 'next', index: 12, aliases: [] }]);
    expect(container.querySelectorAll('p')[11]).toBe(tail);
    expect(container.querySelectorAll('p')[12]?.textContent).toBe('next');
  });

  it('avoids allocating an initial element for every row of a large history', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = container;
    const rows = Array.from({ length: 65 }, (_, index) => ({
      key: String(index), index, aliases: [], longAnswer: index === 64,
    }));
    act(() => root.render(<VirtualMessageRows key="large" rows={rows} scrollRef={scrollRef}
      footer={null} renderRow={() => null} />));
    expect(state.initialCount).toBe(0);
  });

  it('seeks the seeded tail on mount without pulling a reader down on updates', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = container;
    Object.defineProperty(container, 'scrollHeight', { value: 5000 });
    const renderList = (length: number) => act(() => root.render(
      <VirtualMessageRows key="long" rows={Array.from({ length }, (_, index) => ({
        key: String(index), index, aliases: [],
      }))} scrollRef={scrollRef} footer={null} renderRow={() => null} />,
    ));
    renderList(50);
    expect(container.scrollTop).toBe(5000);
    container.scrollTop = 320;
    renderList(51);
    expect(container.scrollTop).toBe(320);
  });

  it('measures a smaller gap for cards grouped with the preceding reply', () => {
    expect(container.querySelector('[data-row-key="media"]')?.parentElement?.className).toBe('pt-3');
    expect(container.querySelector('[data-row-key="next"]')?.parentElement?.className).toBe('pt-8');
  });

  it('keeps the window bounded when message controls gain or regain focus', () => {
    const button = container.querySelector('button')!;
    act(() => button.focus());
    expect(state.viewport).toEqual({ top: 800, bottom: 800 });
    act(() => { button.blur(); button.focus(); });
    expect(state.viewport).toEqual({ top: 800, bottom: 800 });
  });

  it('retains the traversed selection window without measuring the whole history', () => {
    const range = document.createRange(); range.selectNodeContents(container.querySelector('p')!);
    act(() => { window.getSelection()?.addRange(range); document.dispatchEvent(new Event('selectionchange')); });
    expect(state.viewport).toEqual({ top: 800, bottom: 800 });
    act(() => { container.scrollTop = 1200; container.dispatchEvent(new Event('scroll')); });
    expect(state.viewport).toEqual({ top: 2000, bottom: 800 });
    act(() => { container.scrollTop = 400; container.dispatchEvent(new Event('scroll')); });
    expect(state.viewport).toEqual({ top: 1200, bottom: 1600 });
    act(() => { window.getSelection()?.removeAllRanges(); document.dispatchEvent(new Event('selectionchange')); });
    expect(state.viewport).toEqual({ top: 800, bottom: 800 });
  });

  it('uses measured transition heights without collapsing scrollHeight and notifies viewport on mount', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = container;
    const mountedSpy = vi.fn();
    container.addEventListener(CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT, mountedSpy);
    const rows = Array.from({ length: 8 }, (_, index) => ({
      key: `msg-${index}`, index, aliases: [], toolAnswer: index === 7,
    }));
    const measured = [400, 900, 500, 1200, 350, 800, 450, 600];
    act(() => root.render(
      <VirtualMessageRows key="transition" rows={rows} initialHeights={measured} scrollRef={scrollRef}
        footer={null} renderRow={row => <p>{row.key}</p>} />,
    ));
    expect(state.heights).toEqual(measured);
    expect(state.initialCount).toBe(0);
    expect(state.viewport).toEqual({ top: 800, bottom: 800 });
    expect(mountedSpy).toHaveBeenCalledOnce();
    container.removeEventListener(CHAT_VIRTUAL_SCROLL_MOUNTED_EVENT, mountedSpy);
  });

  it('snaps directly to DOM scrollHeight when tail item is already mounted, and seeks via Virtuoso otherwise', () => {
    const scrollRef = createRef<HTMLDivElement>();
    scrollRef.current = container;
    let top = 4000;
    Object.defineProperties(container, {
      clientHeight: { configurable: true, value: 600 },
      scrollHeight: { configurable: true, value: 5200 },
      scrollTop: { configurable: true, get: () => top, set: (v: number) => { top = Math.min(v, 5200 - 600); } },
    });

    // When last item is already mounted, instant end() snaps directly to DOM without scrollToIndex.
    state.renderItemIndex = true;
    act(() => root.render(
      <VirtualMessageRows key="mounted-tail" rows={[
        { key: 'a', index: 0, aliases: [] },
        { key: 'b', index: 1, aliases: [] },
      ]} scrollRef={scrollRef} footer={null} renderRow={row => <div>{row.key}</div>} />,
    ));
    top = 4500;
    chatVirtualScroll(container)?.end(false);
    expect(top).toBe(4600);
    expect(state.scrollToIndex).not.toHaveBeenCalled();

    // Smooth scroll still delegates to Virtuoso scrollToIndex.
    chatVirtualScroll(container)?.end(true);
    expect(state.scrollToIndex).toHaveBeenCalledOnce();

    // When last item is NOT mounted yet, instant end() seeks via Virtuoso even if scrollTop is at limit.
    state.scrollToIndex.mockReset();
    state.renderItemIndex = false;
    act(() => root.render(
      <VirtualMessageRows key="unmounted-tail" rows={[
        { key: 'a', index: 0, aliases: [] },
        { key: 'b', index: 1, aliases: [] },
      ]} scrollRef={scrollRef} footer={null} renderRow={row => <div>{row.key}</div>} />,
    ));
    top = 4600;
    chatVirtualScroll(container)?.end(false);
    expect(state.scrollToIndex).toHaveBeenCalledOnce();
  });
});
