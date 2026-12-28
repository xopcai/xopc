import { create } from 'zustand';

export const NAV_ORDER_STORAGE_KEY = 'xopc-web-sidebar-nav-order-v2';
const LEGACY_NAV_ORDER_STORAGE_KEY = 'xopc-web-sidebar-nav-order';
export const VISIBLE_APP_COUNT_STORAGE_KEY = 'xopc-web-sidebar-visible-app-count-v3';
const PREVIOUS_VISIBLE_APP_COUNT_STORAGE_KEY = 'xopc-web-sidebar-visible-app-count-v2';

export const DEFAULT_VISIBLE_NAV_ITEMS = 4;
export const MIN_VISIBLE_NAV_ITEMS = 1;
export const MAX_VISIBLE_NAV_ITEMS = 8;

export function clampVisibleAppCount(value: number, max = MAX_VISIBLE_NAV_ITEMS): number {
  const upper = Math.max(MIN_VISIBLE_NAV_ITEMS, Math.min(MAX_VISIBLE_NAV_ITEMS, Math.round(max)));
  return Math.min(upper, Math.max(MIN_VISIBLE_NAV_ITEMS, Math.round(value)));
}

function parseIdArray(raw: string | null | undefined): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return [...new Set(parsed.filter((id): id is string => typeof id === 'string'))];
  } catch {
    return null;
  }
}

function readOrder(): string[] {
  try {
    const v2 = parseIdArray(globalThis.localStorage?.getItem(NAV_ORDER_STORAGE_KEY));
    if (v2 !== null) {
      return [
        ...new Set(
          v2.map((id) => {
            if (id.startsWith('nav:capabilities-')) return 'nav:capabilities';
            if (id === 'nav:work-projects') return 'nav:work-tasks';
            return id;
          }),
        ),
      ];
    }
    // Only migrate extension pages the user explicitly promoted into the top visible slots.
    const legacy = parseIdArray(globalThis.localStorage?.getItem(LEGACY_NAV_ORDER_STORAGE_KEY));
    if (legacy) {
      return legacy.slice(0, DEFAULT_VISIBLE_NAV_ITEMS).filter((id) => id.startsWith('ext:'));
    }
    return [];
  } catch {
    return [];
  }
}

function readVisibleAppCount(): number {
  try {
    const stored = Number.parseInt(
      globalThis.localStorage?.getItem(VISIBLE_APP_COUNT_STORAGE_KEY) ?? '',
      10,
    );
    if (Number.isFinite(stored)) return clampVisibleAppCount(stored);
    // Space previously occupied a row outside the adjustable shortcuts.
    const previous = Number.parseInt(
      globalThis.localStorage?.getItem(PREVIOUS_VISIBLE_APP_COUNT_STORAGE_KEY) ?? '',
      10,
    );
    return Number.isFinite(previous) ? clampVisibleAppCount(previous + 1) : DEFAULT_VISIBLE_NAV_ITEMS;
  } catch {
    return DEFAULT_VISIBLE_NAV_ITEMS;
  }
}

function persistOrder(order: string[]): void {
  try {
    globalThis.localStorage?.setItem(NAV_ORDER_STORAGE_KEY, JSON.stringify(order));
  } catch {
    // Keep sorting available when browser storage is unavailable.
  }
}

function persistVisibleCount(count: number): void {
  try {
    globalThis.localStorage?.setItem(VISIBLE_APP_COUNT_STORAGE_KEY, String(count));
  } catch {
    // Ignore unavailable storage and private-mode quota errors.
  }
}

type NavOrderStoreState = {
  order: string[];
  visibleAppCount: number;
  setOrder: (order: string[]) => void;
  setVisibleAppCount: (count: number) => void;
  /**
   * Reorder within the visible sidebar or promote an item from "More" into the visible list.
   * Promoting from overflow auto-expands `visibleAppCount` by 1 (up to MAX_VISIBLE_NAV_ITEMS)
   * so existing visible items aren't unexpectedly pushed out.
   */
  moveToVisibleAt: (
    itemId: string,
    insertIndex: number,
    currentOrderedIds: string[],
    options?: { fromOverflow?: boolean; visibleLimit?: number },
  ) => void;
  /**
   * Demote an item from the visible sidebar into "More" (or reorder within overflow).
   * Demoting from visible auto-contracts `visibleAppCount` by 1 (down to MIN_VISIBLE_NAV_ITEMS)
   * for natural physical conservation.
   */
  moveToOverflow: (
    itemId: string,
    currentOrderedIds: string[],
    options?: { fromVisible?: boolean; visibleLimit?: number; overflowInsertIndex?: number },
  ) => void;
  resetNav: () => void;
};

export const useNavOrderStore = create<NavOrderStoreState>((set, get) => ({
  order: readOrder(),
  visibleAppCount: readVisibleAppCount(),

  setOrder: (order) => {
    const next = [...new Set(order)];
    set({ order: next });
    persistOrder(next);
  },

  setVisibleAppCount: (count) => {
    const next = clampVisibleAppCount(count);
    if (next === get().visibleAppCount) return;
    set({ visibleAppCount: next });
    persistVisibleCount(next);
  },

  moveToVisibleAt: (itemId, insertIndex, currentOrderedIds, options) => {
    const state = get();
    const withoutItem = currentOrderedIds.filter((id) => id !== itemId);
    const effectiveLimit = options?.visibleLimit ?? state.visibleAppCount;
    let nextVisible = state.visibleAppCount;
    if (options?.fromOverflow && effectiveLimit < MAX_VISIBLE_NAV_ITEMS && currentOrderedIds.length > effectiveLimit) {
      nextVisible = clampVisibleAppCount(effectiveLimit + 1);
    }

    const maxVisibleInsert = options?.fromOverflow ? Math.max(0, nextVisible - 1) : withoutItem.length;
    const clampedIndex = Math.max(0, Math.min(withoutItem.length, maxVisibleInsert, insertIndex));
    const nextOrdered = [...withoutItem];
    nextOrdered.splice(clampedIndex, 0, itemId);

    // Retain unavailable extensions so temporarily disabling one preserves its preference.
    const currentSet = new Set(nextOrdered);
    const preservedHidden = state.order.filter((id) => id.startsWith('ext:') && !currentSet.has(id) && id !== itemId);
    const nextOrder = [...nextOrdered, ...preservedHidden];

    set({ order: nextOrder, visibleAppCount: nextVisible });
    persistOrder(nextOrder);
    if (nextVisible !== state.visibleAppCount) {
      persistVisibleCount(nextVisible);
    }
  },

  moveToOverflow: (itemId, currentOrderedIds, options) => {
    const state = get();
    const effectiveLimit = options?.visibleLimit ?? state.visibleAppCount;
    const fromVisible = options?.fromVisible ?? false;
    // Never leave the primary visible area completely empty.
    if (fromVisible && effectiveLimit <= MIN_VISIBLE_NAV_ITEMS) {
      return;
    }

    const withoutItem = currentOrderedIds.filter((id) => id !== itemId);
    const nextVisible = fromVisible
      ? clampVisibleAppCount(effectiveLimit - 1)
      : state.visibleAppCount;
    const overflowStart = Math.min(withoutItem.length, fromVisible ? nextVisible : effectiveLimit);
    const targetIndex =
      options?.overflowInsertIndex !== undefined
        ? Math.max(overflowStart, Math.min(withoutItem.length, overflowStart + options.overflowInsertIndex))
        : withoutItem.length;

    const nextOrdered = [...withoutItem];
    nextOrdered.splice(targetIndex, 0, itemId);

    const currentSet = new Set(nextOrdered);
    const preservedHidden = state.order.filter((id) => id.startsWith('ext:') && !currentSet.has(id) && id !== itemId);
    const nextOrder = [...nextOrdered, ...preservedHidden];

    set({ order: nextOrder, visibleAppCount: nextVisible });
    persistOrder(nextOrder);
    if (nextVisible !== state.visibleAppCount) {
      persistVisibleCount(nextVisible);
    }
  },

  resetNav: () => {
    set({ order: [], visibleAppCount: DEFAULT_VISIBLE_NAV_ITEMS });
    persistOrder([]);
    persistVisibleCount(DEFAULT_VISIBLE_NAV_ITEMS);
  },
}));
