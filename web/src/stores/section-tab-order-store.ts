import { create } from 'zustand';

import {
  CAPABILITY_SECTIONS,
  capabilityPath,
  LIBRARY_SECTIONS,
  librarySectionPath,
  WORK_SECTIONS,
  workSectionPath,
  type CapabilitySection,
  type LibrarySection,
  type WorkSection,
} from '@/navigation/product-navigation';

export const SECTION_TAB_ORDER_STORAGE_KEY = 'xopc-web-section-tab-order-v1';

export type SectionTabOrderScope = 'capabilities' | 'work' | 'library';

export type SectionTabOrdersMap = Partial<Record<SectionTabOrderScope, string[]>>;

const VALID_SCOPES = new Set<string>(['capabilities', 'work', 'library']);

function parseIdArray(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const unique = [...new Set(raw.filter((id): id is string => typeof id === 'string' && id.length > 0))];
  return unique.length > 0 ? unique : null;
}

function readStoredOrders(): SectionTabOrdersMap {
  try {
    const raw = globalThis.localStorage?.getItem(SECTION_TAB_ORDER_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: SectionTabOrdersMap = {};
    for (const [scope, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!VALID_SCOPES.has(scope)) continue;
      const ids = parseIdArray(value);
      if (ids) {
        result[scope as SectionTabOrderScope] = ids;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function persistOrders(orders: SectionTabOrdersMap): void {
  try {
    if (Object.keys(orders).length === 0) {
      globalThis.localStorage?.removeItem(SECTION_TAB_ORDER_STORAGE_KEY);
    } else {
      globalThis.localStorage?.setItem(SECTION_TAB_ORDER_STORAGE_KEY, JSON.stringify(orders));
    }
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

/**
 * Reconcile a user-saved tab order against the canonical section list:
 * preserves saved relative order, drops removed IDs, and appends newly added sections.
 */
export function resolveOrderedSections<T extends string>(
  stored: readonly string[] | undefined,
  defaults: readonly T[],
): T[] {
  if (!stored || stored.length === 0) return [...defaults];
  const allowed = new Set<string>(defaults);
  const seen = new Set<string>();
  const resolved: T[] = [];

  for (const id of stored) {
    if (!allowed.has(id) || seen.has(id)) continue;
    seen.add(id);
    resolved.push(id as T);
  }
  for (const id of defaults) {
    if (seen.has(id)) continue;
    seen.add(id);
    resolved.push(id);
  }
  return resolved;
}

export function isCustomSectionOrder<T extends string>(
  stored: readonly string[] | undefined,
  defaults: readonly T[],
): boolean {
  const resolved = resolveOrderedSections(stored, defaults);
  if (resolved.length !== defaults.length) return true;
  return resolved.some((id, index) => id !== defaults[index]);
}

export function resolveDefaultCapabilitySection(orders: SectionTabOrdersMap): CapabilitySection {
  return resolveOrderedSections(orders.capabilities, CAPABILITY_SECTIONS)[0];
}

export function resolveDefaultWorkSection(orders: SectionTabOrdersMap): WorkSection {
  return resolveOrderedSections(orders.work, WORK_SECTIONS)[0];
}

export function resolveDefaultLibrarySection(orders: SectionTabOrdersMap): LibrarySection {
  return resolveOrderedSections(orders.library, LIBRARY_SECTIONS)[0];
}

export function resolveDefaultHubPath(
  hub: 'capabilities' | 'work' | 'library',
  orders: SectionTabOrdersMap,
): string {
  switch (hub) {
    case 'capabilities':
      return capabilityPath(resolveDefaultCapabilitySection(orders));
    case 'work':
      return workSectionPath(resolveDefaultWorkSection(orders));
    case 'library':
      return librarySectionPath(resolveDefaultLibrarySection(orders));
  }
}

type SectionTabOrderState = {
  orders: SectionTabOrdersMap;
  moveItem: <T extends string>(
    scope: SectionTabOrderScope,
    defaults: readonly T[],
    id: T,
    toIndex: number,
  ) => T[];
  moveToFront: <T extends string>(
    scope: SectionTabOrderScope,
    defaults: readonly T[],
    id: T,
  ) => T[];
  resetScope: (scope: SectionTabOrderScope) => void;
  resetAll: () => void;
};

export const useSectionTabOrderStore = create<SectionTabOrderState>((set, get) => ({
  orders: readStoredOrders(),

  moveItem: (scope, defaults, id, toIndex) => {
    const current = resolveOrderedSections(get().orders[scope], defaults);
    const fromIndex = current.indexOf(id);
    if (fromIndex < 0) return current;

    const clampedTo = Math.max(0, Math.min(current.length - 1, Math.round(toIndex)));
    if (clampedTo === fromIndex) return current;

    const next = [...current];
    next.splice(fromIndex, 1);
    next.splice(clampedTo, 0, id);

    const nextOrders: SectionTabOrdersMap = { ...get().orders };
    if (isCustomSectionOrder(next, defaults)) {
      nextOrders[scope] = next;
    } else {
      delete nextOrders[scope];
    }

    set({ orders: nextOrders });
    persistOrders(nextOrders);
    return next;
  },

  moveToFront: (scope, defaults, id) => get().moveItem(scope, defaults, id, 0),

  resetScope: (scope) => {
    const current = get().orders;
    if (!(scope in current)) return;
    const nextOrders: SectionTabOrdersMap = { ...current };
    delete nextOrders[scope];
    set({ orders: nextOrders });
    persistOrders(nextOrders);
  },

  resetAll: () => {
    set({ orders: {} });
    persistOrders({});
  },
}));
