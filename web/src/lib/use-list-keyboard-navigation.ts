import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';

export interface UseListKeyboardNavigationOptions<T> {
  items: readonly T[];
  /** Whether the list is open/visible. Resets active index when transitioning to true. */
  isOpen?: boolean;
  /** Index of the currently selected item (used as initial active index when opened). */
  selectedIndex?: number;
  /** Optional predicate to skip disabled items during keyboard navigation. */
  isDisabled?: (item: T, index: number) => boolean;
  /** Called when the user confirms the active item via Enter. */
  onSelect: (item: T, index: number) => void;
  /** Whether ArrowDown/ArrowUp wraps around ends. Default: true. */
  loop?: boolean;
  /** When this key changes (e.g. search query), active index resets to selectedIndex (if empty) or first enabled item. */
  resetKey?: string | number;
  /** Optional predicate to decide whether Enter should be handled for the current event target. */
  shouldHandleEnter?: (event: ReactKeyboardEvent<HTMLElement>) => boolean;
}

export interface UseListKeyboardNavigationResult {
  activeIndex: number;
  setActiveIndex: (index: number) => void;
  /** Bind to option elements (`ref={registerItem(index)}`) to auto-scroll on keyboard navigation. */
  registerItem: (index: number) => (node: HTMLElement | null) => void;
  /** Bind to `onKeyDown` on the popover content, listbox, or search input container. */
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
  /** Bind to `onMouseMove` or `onMouseEnter` on option elements to sync highlight without scrolling. */
  handleOptionPointerHover: (index: number) => void;
}

function findFirstEnabled<T>(
  items: readonly T[],
  isDisabled?: (item: T, index: number) => boolean,
): number {
  for (let i = 0; i < items.length; i += 1) {
    if (!isDisabled?.(items[i], i)) return i;
  }
  return -1;
}

function findLastEnabled<T>(
  items: readonly T[],
  isDisabled?: (item: T, index: number) => boolean,
): number {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    if (!isDisabled?.(items[i], i)) return i;
  }
  return -1;
}

function findNextEnabled<T>(
  items: readonly T[],
  fromIndex: number,
  delta: 1 | -1,
  loop: boolean,
  isDisabled?: (item: T, index: number) => boolean,
): number {
  const count = items.length;
  if (count === 0) return -1;

  if (fromIndex < 0 || fromIndex >= count) {
    return delta === 1 ? findFirstEnabled(items, isDisabled) : findLastEnabled(items, isDisabled);
  }

  for (let step = 1; step <= count; step += 1) {
    const raw = fromIndex + delta * step;
    if (!loop && (raw < 0 || raw >= count)) return fromIndex;
    const candidate = ((raw % count) + count) % count;
    if (!isDisabled?.(items[candidate], candidate)) return candidate;
  }
  return -1;
}

function defaultShouldHandleEnter(event: ReactKeyboardEvent<HTMLElement>): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return true;
  const interactive = target.closest('button, a');
  if (!interactive) return true;
  return interactive.hasAttribute('data-list-option');
}

/**
 * Shared ArrowUp/ArrowDown/Home/End + Enter keyboard navigation for popover/modal option lists.
 * Keeps focus on the search input or container while highlighting and scrolling the active option.
 */
export function useListKeyboardNavigation<T>({
  items,
  isOpen = true,
  selectedIndex = -1,
  isDisabled,
  onSelect,
  loop = true,
  resetKey,
  shouldHandleEnter = defaultShouldHandleEnter,
}: UseListKeyboardNavigationOptions<T>): UseListKeyboardNavigationResult {
  const resolveInitialIndex = useCallback((): number => {
    if (selectedIndex >= 0 && selectedIndex < items.length && !isDisabled?.(items[selectedIndex], selectedIndex)) {
      return selectedIndex;
    }
    return findFirstEnabled(items, isDisabled);
  }, [isDisabled, items, selectedIndex]);

  const [rawActiveIndex, setRawActiveIndex] = useState<number>(() => (isOpen ? resolveInitialIndex() : -1));
  const itemNodesRef = useRef<Map<number, HTMLElement>>(new Map());
  const scrollOnActiveChangeRef = useRef(false);
  const wasOpenRef = useRef(isOpen);
  const prevResetKeyRef = useRef(resetKey);

  // Reset highlight when opening or when resetKey (e.g. search query) changes.
  useEffect(() => {
    const justOpened = isOpen && !wasOpenRef.current;
    const resetChanged = prevResetKeyRef.current !== resetKey;
    wasOpenRef.current = isOpen;
    prevResetKeyRef.current = resetKey;

    if (!isOpen) return;
    if (justOpened || resetChanged) {
      scrollOnActiveChangeRef.current = false;
      setRawActiveIndex(resolveInitialIndex());
    }
  }, [isOpen, resetKey, resolveInitialIndex]);

  // Ensure activeIndex always points to an in-bounds enabled item.
  const activeIndex = (() => {
    if (!isOpen || items.length === 0) return -1;
    if (rawActiveIndex >= 0 && rawActiveIndex < items.length && !isDisabled?.(items[rawActiveIndex], rawActiveIndex)) {
      return rawActiveIndex;
    }
    return resolveInitialIndex();
  })();

  // Scroll the newly highlighted option into view when navigated via keyboard.
  useLayoutEffect(() => {
    if (!isOpen || activeIndex < 0 || !scrollOnActiveChangeRef.current) return;
    scrollOnActiveChangeRef.current = false;
    itemNodesRef.current.get(activeIndex)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, isOpen]);

  const registerItem = useCallback((index: number) => (node: HTMLElement | null) => {
    if (node) itemNodesRef.current.set(index, node);
    else itemNodesRef.current.delete(index);
  }, []);

  const setActiveIndex = useCallback((index: number) => {
    scrollOnActiveChangeRef.current = false;
    setRawActiveIndex(index);
  }, []);

  const handleOptionPointerHover = useCallback(
    (index: number) => {
      if (index < 0 || index >= items.length) return;
      if (isDisabled?.(items[index], index)) return;
      scrollOnActiveChangeRef.current = false;
      setRawActiveIndex(index);
    },
    [isDisabled, items],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!isOpen || items.length === 0) return;
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = findNextEnabled(items, activeIndex, delta, loop, isDisabled);
        if (nextIndex < 0) return;
        event.preventDefault();
        scrollOnActiveChangeRef.current = true;
        setRawActiveIndex(nextIndex);
        if (nextIndex === activeIndex) {
          itemNodesRef.current.get(nextIndex)?.scrollIntoView?.({ block: 'nearest' });
        }
        return;
      }

      if (event.key === 'Home' || event.key === 'End') {
        // Don't hijack Home/End while typing in a text/search input.
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
        const nextIndex = event.key === 'Home'
          ? findFirstEnabled(items, isDisabled)
          : findLastEnabled(items, isDisabled);
        if (nextIndex < 0) return;
        event.preventDefault();
        scrollOnActiveChangeRef.current = true;
        setRawActiveIndex(nextIndex);
        return;
      }

      if (event.key === 'Enter') {
        if (!shouldHandleEnter(event)) return;
        if (activeIndex < 0 || activeIndex >= items.length) return;
        const item = items[activeIndex];
        if (isDisabled?.(item, activeIndex)) return;
        event.preventDefault();
        onSelect(item, activeIndex);
      }
    },
    [activeIndex, isDisabled, isOpen, items, loop, onSelect, shouldHandleEnter],
  );

  return {
    activeIndex,
    setActiveIndex,
    registerItem,
    handleKeyDown,
    handleOptionPointerHover,
  };
}
