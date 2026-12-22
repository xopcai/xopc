import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { create } from 'zustand';

import { CAPABILITY_SECTIONS, type CapabilitySection } from '@/navigation/product-navigation';

export const NAV_ROUTE_MEMORY_STORAGE_KEY = 'xopc-web-nav-route-memory-v1';

const CAPABILITY_SECTION_SET = new Set<string>(CAPABILITY_SECTIONS);

function isPath(pathname: string, root: string): boolean {
  return pathname === root || pathname.startsWith(`${root}/`);
}

function readStoredRoutes(): Record<string, string> {
  try {
    const raw = globalThis.sessionStorage?.getItem(NAV_ROUTE_MEMORY_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string' && value.startsWith('/')) {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

function writeStoredRoutes(routes: Record<string, string>): void {
  try {
    globalThis.sessionStorage?.setItem(NAV_ROUTE_MEMORY_STORAGE_KEY, JSON.stringify(routes));
  } catch {
    // Ignore storage quota / private-mode errors.
  }
}

/**
 * Derive all route-memory buckets (top-level nav + within-hub section tabs)
 * that should remember the given pathname.
 */
export function routeMemoryKeysForPath(pathname: string): string[] {
  const keys: string[] = [];

  if (isPath(pathname, '/tasks')) {
    keys.push('nav:work-tasks');
    if (isPath(pathname, '/tasks/automations')) {
      keys.push('work:automations');
    } else if (isPath(pathname, '/tasks/calendar')) {
      keys.push('work:calendar');
    } else {
      keys.push('work:tasks');
    }
    return keys;
  }

  if (isPath(pathname, '/projects')) {
    keys.push('nav:work-tasks', 'work:projects');
    return keys;
  }

  if (isPath(pathname, '/notes')) {
    keys.push('nav:space-library', 'library:notes');
    return keys;
  }

  if (isPath(pathname, '/space')) {
    keys.push('nav:space-library', 'library:files');
    return keys;
  }

  if (isPath(pathname, '/apps')) {
    keys.push('nav:apps-library');
    return keys;
  }

  if (isPath(pathname, '/capabilities')) {
    keys.push('nav:capabilities');
    const segment = pathname.split('/')[2];
    const section = (segment && CAPABILITY_SECTION_SET.has(segment)
      ? segment
      : CAPABILITY_SECTIONS[0]) as CapabilitySection;
    keys.push(`capabilities:${section}`);
    return keys;
  }

  if (isPath(pathname, '/user-model')) {
    keys.push('nav:me-overview');
    return keys;
  }

  if (pathname.startsWith('/extensions/')) {
    const parts = pathname.split('/').filter(Boolean);
    if (parts.length >= 3) {
      const extensionId = decodeURIComponent(parts[1]);
      const pageId = decodeURIComponent(parts[2]);
      keys.push(`ext:${extensionId}:${pageId}`);
    }
    return keys;
  }

  return keys;
}

function normalizeRememberedTarget(pathname: string, search = ''): string | null {
  if (!pathname.startsWith('/')) return null;
  if (search) {
    const params = new URLSearchParams(search);
    if (params.get('chrome') === 'compact') return null;
  }
  return `${pathname}${search}`;
}

export function resolveRememberedRoute(
  routes: Record<string, string>,
  key: string,
  fallback: string,
  active: boolean,
): string {
  if (active) return fallback;
  return routes[key] || fallback;
}

type NavRouteMemoryState = {
  routes: Record<string, string>;
  recordLocation: (pathname: string, search?: string) => void;
  reset: () => void;
};

export const useNavRouteMemoryStore = create<NavRouteMemoryState>((set, get) => ({
  routes: readStoredRoutes(),
  recordLocation: (pathname, search = '') => {
    const target = normalizeRememberedTarget(pathname, search);
    if (!target) return;
    const keys = routeMemoryKeysForPath(pathname);
    if (keys.length === 0) return;

    const current = get().routes;
    let changed = false;
    for (const key of keys) {
      if (current[key] !== target) {
        changed = true;
        break;
      }
    }
    if (!changed) return;

    const next = { ...current };
    for (const key of keys) {
      next[key] = target;
    }
    set({ routes: next });
    writeStoredRoutes(next);
  },
  reset: () => {
    set({ routes: {} });
    try {
      globalThis.sessionStorage?.removeItem(NAV_ROUTE_MEMORY_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  },
}));

/** Record active route into top-level and hub-section memory buckets on navigation. */
export function useNavRouteMemory(): void {
  const { pathname, search } = useLocation();
  const recordLocation = useNavRouteMemoryStore((s) => s.recordLocation);

  useEffect(() => {
    recordLocation(pathname, search);
  }, [pathname, search, recordLocation]);
}
