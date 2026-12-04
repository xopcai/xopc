import { create } from 'zustand';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import type { ProductDomainId, ProductSectionId } from '@/navigation/product-navigation';

export type ExperiencePreset = 'focused' | 'standard' | 'full';
export type DisclosureModuleId =
  | 'tasks'
  | 'projects'
  | 'calendar'
  | 'automations'
  | 'space'
  | 'apps'
  | 'capabilities';
export type DeepUnderstandingInviteStatus = 'pending' | 'snoozed' | 'dismissed' | 'completed';

export interface ModuleDisclosureEntry {
  unlocked: boolean;
  pinnedInNav: boolean;
  unlockedAt?: number;
  source?: 'auto' | 'manual';
  seenSpotlight?: boolean;
}

export interface WorkspaceDisclosureState {
  version: 1;
  preset: ExperiencePreset;
  firstSeenAt: number;
  completedTurns: number;
  activeDays: string[];
  deepUnderstandingInvite: {
    status: DeepUnderstandingInviteStatus;
    snoozedUntil?: number;
  };
  modules: Record<DisclosureModuleId, ModuleDisclosureEntry>;
}

export interface DisclosureSpotlight {
  module: DisclosureModuleId;
}

const TWO_DAYS_MS = 48 * 60 * 60 * 1000;

function formatLocalDayKey(now = Date.now()): string {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function defaultModule(): ModuleDisclosureEntry {
  return { unlocked: false, pinnedInNav: false, seenSpotlight: false };
}

export function createDefaultDisclosureState(now = Date.now()): WorkspaceDisclosureState {
  return {
    version: 1,
    preset: 'focused',
    firstSeenAt: now,
    completedTurns: 0,
    activeDays: [formatLocalDayKey(now)],
    deepUnderstandingInvite: { status: 'pending' },
    modules: {
      tasks: defaultModule(),
      projects: defaultModule(),
      calendar: defaultModule(),
      automations: defaultModule(),
      space: defaultModule(),
      apps: defaultModule(),
      capabilities: defaultModule(),
    },
  };
}

const WORK_SECTION_TO_MODULE: Partial<Record<ProductSectionId, DisclosureModuleId>> = {
  'work-tasks': 'tasks',
  'work-projects': 'projects',
  'work-calendar': 'calendar',
  'work-automations': 'automations',
};

const STANDARD_WORK_MODULES = new Set<DisclosureModuleId>(['tasks', 'projects', 'calendar']);

export function isWorkSectionVisible(
  disclosure: WorkspaceDisclosureState,
  sectionId: ProductSectionId,
): boolean {
  const moduleId = WORK_SECTION_TO_MODULE[sectionId];
  if (!moduleId) return true;
  if (disclosure.preset === 'full') return true;
  if (disclosure.preset === 'standard') {
    return STANDARD_WORK_MODULES.has(moduleId) || disclosure.modules[moduleId].unlocked;
  }
  return disclosure.modules[moduleId].unlocked;
}

export function isSidebarDomainVisible(
  disclosure: WorkspaceDisclosureState,
  domainId: ProductDomainId,
): boolean {
  if (domainId === 'work' || domainId === 'me') return true;
  if (disclosure.preset === 'full') return true;
  if (disclosure.preset === 'standard') {
    if (domainId === 'space') return true;
    const entry = disclosure.modules[domainId];
    return Boolean(entry?.unlocked && entry.pinnedInNav);
  }
  const entry = disclosure.modules[domainId];
  return Boolean(entry?.unlocked && entry.pinnedInNav);
}

export function isModuleVisibleInNav(
  disclosure: WorkspaceDisclosureState,
  moduleId: DisclosureModuleId,
): boolean {
  if (moduleId === 'space' || moduleId === 'apps' || moduleId === 'capabilities') {
    return isSidebarDomainVisible(disclosure, moduleId);
  }
  const sectionId = `work-${moduleId}` as ProductSectionId;
  return isWorkSectionVisible(disclosure, sectionId);
}

export function isDeepUnderstandingInviteEligible(
  disclosure: WorkspaceDisclosureState,
  workDiscoveryPending: boolean,
  now = Date.now(),
): boolean {
  if (!workDiscoveryPending) return false;
  const invite = disclosure.deepUnderstandingInvite;
  if (invite.status === 'dismissed' || invite.status === 'completed') return false;
  if (invite.status === 'snoozed') {
    return typeof invite.snoozedUntil === 'number' && now >= invite.snoozedUntil;
  }
  return (
    disclosure.completedTurns >= 2
    || disclosure.activeDays.length >= 2
    || now - disclosure.firstSeenAt >= TWO_DAYS_MS
  );
}

interface WorkspaceDisclosureStore {
  disclosure: WorkspaceDisclosureState;
  loaded: boolean;
  exploreOpen: boolean;
  justUnlocked: DisclosureModuleId | null;
  spotlight: DisclosureSpotlight | null;
  hydrate: () => Promise<void>;
  applyServerState: (next: WorkspaceDisclosureState) => void;
  setPreset: (preset: ExperiencePreset) => Promise<void>;
  setModuleVisibility: (moduleId: DisclosureModuleId, visible: boolean) => Promise<void>;
  unpinModule: (moduleId: DisclosureModuleId) => Promise<void>;
  unlockModule: (
    moduleId: DisclosureModuleId,
    opts?: { pinInNav?: boolean; source?: 'auto' | 'manual'; showSpotlight?: boolean },
  ) => Promise<void>;
  recordActivity: (opts?: { completedTurn?: boolean }) => Promise<void>;
  updateDeepUnderstandingInvite: (
    status: DeepUnderstandingInviteStatus,
    snoozedUntil?: number,
  ) => Promise<void>;
  setExploreOpen: (open: boolean) => void;
  dismissSpotlight: () => void;
  resetLocal: () => void;
}

let highlightTimer: ReturnType<typeof setTimeout> | null = null;

function isWorkspaceDisclosureState(value: unknown): value is WorkspaceDisclosureState {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return record.version === 1
    && (record.preset === 'focused' || record.preset === 'standard' || record.preset === 'full')
    && typeof record.modules === 'object'
    && record.modules !== null;
}

export const useWorkspaceDisclosureStore = create<WorkspaceDisclosureStore>((set, get) => ({
  disclosure: createDefaultDisclosureState(),
  loaded: false,
  exploreOpen: false,
  justUnlocked: null,
  spotlight: null,

  hydrate: async () => {
    try {
      const res = await fetchJson<{ ok: boolean; state: WorkspaceDisclosureState }>(
        apiUrl('/api/workspace/disclosure'),
      );
      if (res?.ok && isWorkspaceDisclosureState(res.state)) {
        set({ disclosure: res.state, loaded: true });
      }
    } catch {
      set({ loaded: true });
    }
  },

  applyServerState: (next) => {
    if (!isWorkspaceDisclosureState(next)) return;
    const prev = get().disclosure;
    let autoSpotlightModule: DisclosureModuleId | null = null;
    for (const moduleId of Object.keys(next.modules) as DisclosureModuleId[]) {
      if (
        !prev.modules[moduleId]?.unlocked
        && next.modules[moduleId]?.unlocked
        && !next.modules[moduleId]?.seenSpotlight
        && next.modules[moduleId]?.source === 'auto'
        && next.preset === 'focused'
      ) {
        autoSpotlightModule = moduleId;
        break;
      }
    }
    set({
      disclosure: next,
      loaded: true,
      ...(autoSpotlightModule
        ? { spotlight: { module: autoSpotlightModule }, justUnlocked: autoSpotlightModule }
        : {}),
    });
    if (autoSpotlightModule) {
      if (highlightTimer) clearTimeout(highlightTimer);
      const target = autoSpotlightModule;
      highlightTimer = setTimeout(() => {
        if (get().justUnlocked === target) set({ justUnlocked: null });
      }, 3000);
    }
  },

  setPreset: async (preset) => {
    const prev = get().disclosure;
    set({ disclosure: { ...prev, preset } });
    try {
      const res = await fetchJson<{ ok: boolean; state: WorkspaceDisclosureState }>(
        apiUrl('/api/workspace/disclosure'),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ preset }),
        },
      );
      if (res?.ok && isWorkspaceDisclosureState(res.state)) {
        set({ disclosure: res.state });
      }
    } catch {
      // Keep optimistic state locally if offline.
    }
  },

  setModuleVisibility: async (moduleId, visible) => {
    const prev = get().disclosure;
    const nextPreset: ExperiencePreset = prev.preset === 'full' && !visible ? 'focused' : prev.preset;
    const existing = prev.modules[moduleId];
    const nextModule: ModuleDisclosureEntry = {
      ...existing,
      unlocked: visible ? true : false,
      pinnedInNav: visible,
      unlockedAt: visible ? (existing.unlockedAt ?? Date.now()) : existing.unlockedAt,
      source: 'manual',
      seenSpotlight: true,
    };
    set({
      disclosure: {
        ...prev,
        preset: nextPreset,
        modules: { ...prev.modules, [moduleId]: nextModule },
      },
    });
    try {
      const res = await fetchJson<{ ok: boolean; state: WorkspaceDisclosureState }>(
        apiUrl('/api/workspace/disclosure'),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(nextPreset !== prev.preset ? { preset: nextPreset } : {}),
            modules: {
              [moduleId]: {
                unlocked: visible,
                pinnedInNav: visible,
                seenSpotlight: true,
                source: 'manual',
              },
            },
          }),
        },
      );
      if (res?.ok && isWorkspaceDisclosureState(res.state)) {
        set({ disclosure: res.state });
      }
    } catch {
      // Keep optimistic update.
    }
  },

  unpinModule: async (moduleId) => {
    const prev = get().disclosure;
    const existing = prev.modules[moduleId];
    if (!existing?.pinnedInNav) return;
    set({
      disclosure: {
        ...prev,
        modules: {
          ...prev.modules,
          [moduleId]: { ...existing, pinnedInNav: false },
        },
      },
    });
    try {
      const res = await fetchJson<{ ok: boolean; state: WorkspaceDisclosureState }>(
        apiUrl('/api/workspace/disclosure'),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modules: { [moduleId]: { pinnedInNav: false } } }),
        },
      );
      if (res?.ok && isWorkspaceDisclosureState(res.state)) {
        set({ disclosure: res.state });
      }
    } catch {
      // Keep optimistic update.
    }
  },

  unlockModule: async (moduleId, opts) => {
    const prev = get().disclosure;
    const existing = prev.modules[moduleId];
    const source = opts?.source ?? 'auto';
    const newlyUnlocked = !existing.unlocked;
    const targetPinned = opts?.pinInNav ?? (newlyUnlocked ? true : existing.pinnedInNav);
    if (!newlyUnlocked && existing.pinnedInNav === targetPinned) return;

    const shouldSpotlight = newlyUnlocked
      && (opts?.showSpotlight ?? (source === 'auto' && prev.preset === 'focused'));

    set({
      disclosure: {
        ...prev,
        modules: {
          ...prev.modules,
          [moduleId]: {
            ...existing,
            unlocked: true,
            pinnedInNav: targetPinned,
            unlockedAt: existing.unlockedAt ?? Date.now(),
            source: existing.source ?? source,
          },
        },
      },
      ...(shouldSpotlight ? { spotlight: { module: moduleId }, justUnlocked: moduleId } : {}),
    });

    if (shouldSpotlight) {
      if (highlightTimer) clearTimeout(highlightTimer);
      highlightTimer = setTimeout(() => {
        if (get().justUnlocked === moduleId) set({ justUnlocked: null });
      }, 3000);
    }

    try {
      const res = await fetchJson<{ ok: boolean; state: WorkspaceDisclosureState }>(
        apiUrl('/api/workspace/disclosure/unlock'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ module: moduleId, pinInNav: targetPinned, source }),
        },
      );
      if (res?.ok && isWorkspaceDisclosureState(res.state)) {
        set({ disclosure: res.state });
      }
    } catch {
      // Keep optimistic update.
    }
  },

  recordActivity: async (opts) => {
    const prev = get().disclosure;
    const dayKey = formatLocalDayKey();
    const nextDays = prev.activeDays.includes(dayKey)
      ? prev.activeDays
      : [...prev.activeDays, dayKey].slice(-14);
    const nextTurns = opts?.completedTurn ? prev.completedTurns + 1 : prev.completedTurns;
    if (nextDays.length === prev.activeDays.length && nextTurns === prev.completedTurns) return;

    set({
      disclosure: {
        ...prev,
        completedTurns: nextTurns,
        activeDays: nextDays,
      },
    });

    try {
      const res = await fetchJson<{ ok: boolean; state: WorkspaceDisclosureState }>(
        apiUrl('/api/workspace/disclosure/activity'),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ completedTurn: opts?.completedTurn, dayKey }),
        },
      );
      if (res?.ok && isWorkspaceDisclosureState(res.state)) {
        set({ disclosure: res.state });
      }
    } catch {
      // Ignore offline errors.
    }
  },

  updateDeepUnderstandingInvite: async (status, snoozedUntil) => {
    const prev = get().disclosure;
    const nextInvite = {
      status,
      ...(typeof snoozedUntil === 'number' ? { snoozedUntil } : {}),
    };
    set({ disclosure: { ...prev, deepUnderstandingInvite: nextInvite } });
    try {
      const res = await fetchJson<{ ok: boolean; state: WorkspaceDisclosureState }>(
        apiUrl('/api/workspace/disclosure'),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deepUnderstandingInvite: nextInvite }),
        },
      );
      if (res?.ok && isWorkspaceDisclosureState(res.state)) {
        set({ disclosure: res.state });
      }
    } catch {
      // Keep optimistic update.
    }
  },

  setExploreOpen: (open) => set({ exploreOpen: open }),

  dismissSpotlight: () => {
    const current = get().spotlight;
    set({ spotlight: null });
    if (!current) return;
    const moduleId = current.module;
    const prev = get().disclosure;
    set({
      disclosure: {
        ...prev,
        modules: {
          ...prev.modules,
          [moduleId]: { ...prev.modules[moduleId], seenSpotlight: true },
        },
      },
    });
    void fetchJson(apiUrl('/api/workspace/disclosure'), {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modules: { [moduleId]: { seenSpotlight: true } } }),
    }).catch(() => {});
  },

  resetLocal: () => set({
    disclosure: createDefaultDisclosureState(),
    loaded: false,
    exploreOpen: false,
    justUnlocked: null,
    spotlight: null,
  }),
}));
