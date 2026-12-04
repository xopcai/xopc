import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

import { resolveStateDir } from '../config/paths.js';
import { createLogger } from '../utils/logger.js';

import {
  DISCLOSURE_MODULE_IDS,
  WorkspaceDisclosureStateSchema,
  type DisclosureModuleId,
  type ModuleDisclosureEntry,
  type WorkspaceDisclosureActivityRequest,
  type WorkspaceDisclosureModules,
  type WorkspaceDisclosurePatch,
  type WorkspaceDisclosureState,
  type WorkspaceDisclosureUnlockRequest,
} from './types.js';

const log = createLogger('WorkspaceDisclosure');
const DISCLOSURE_FILENAME = 'workspace-disclosure.json';
const MAX_ACTIVE_DAYS = 14;

export function resolveWorkspaceDisclosurePath(): string {
  return join(resolveStateDir(), DISCLOSURE_FILENAME);
}

export function formatLocalDayKey(now = Date.now()): string {
  const date = new Date(now);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function createDefaultModuleEntry(): ModuleDisclosureEntry {
  return {
    unlocked: false,
    pinnedInNav: false,
    seenSpotlight: false,
  };
}

function createDefaultModules(): WorkspaceDisclosureModules {
  return {
    tasks: createDefaultModuleEntry(),
    projects: createDefaultModuleEntry(),
    calendar: createDefaultModuleEntry(),
    automations: createDefaultModuleEntry(),
    space: createDefaultModuleEntry(),
    apps: createDefaultModuleEntry(),
    capabilities: createDefaultModuleEntry(),
  };
}

export function createDefaultWorkspaceDisclosureState(now = Date.now()): WorkspaceDisclosureState {
  return {
    version: 1,
    preset: 'focused',
    firstSeenAt: now,
    completedTurns: 0,
    activeDays: [formatLocalDayKey(now)],
    deepUnderstandingInvite: {
      status: 'pending',
    },
    modules: createDefaultModules(),
  };
}

export function readWorkspaceDisclosureState(
  filePath = resolveWorkspaceDisclosurePath(),
  now = Date.now(),
): WorkspaceDisclosureState {
  if (!existsSync(filePath)) {
    return createDefaultWorkspaceDisclosureState(now);
  }
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf-8')) as unknown;
    const parsed = WorkspaceDisclosureStateSchema.safeParse(raw);
    if (parsed.success) {
      return parsed.data;
    }
    log.warn({ path: filePath, issues: parsed.error.issues.length }, 'Invalid workspace disclosure state; using default');
  } catch (err) {
    log.warn({ err, path: filePath }, 'Failed to read workspace disclosure state; using default');
  }
  return createDefaultWorkspaceDisclosureState(now);
}

export function writeWorkspaceDisclosureState(
  state: WorkspaceDisclosureState,
  filePath = resolveWorkspaceDisclosurePath(),
): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tempPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, JSON.stringify(state, null, 2), 'utf-8');
    renameSync(tempPath, filePath);
  } catch (err) {
    try {
      if (existsSync(tempPath)) unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors after write failure.
    }
    throw err;
  }
}

export function patchWorkspaceDisclosureState(
  patch: WorkspaceDisclosurePatch,
  filePath = resolveWorkspaceDisclosurePath(),
  now = Date.now(),
): { state: WorkspaceDisclosureState; changed: boolean } {
  if (patch.reset) {
    const fresh = createDefaultWorkspaceDisclosureState(now);
    writeWorkspaceDisclosureState(fresh, filePath);
    return { state: fresh, changed: true };
  }

  const current = readWorkspaceDisclosureState(filePath, now);
  const next: WorkspaceDisclosureState = {
    ...current,
    deepUnderstandingInvite: { ...current.deepUnderstandingInvite },
    modules: { ...current.modules },
  };
  let changed = false;

  if (patch.preset && patch.preset !== current.preset) {
    next.preset = patch.preset;
    changed = true;
  }

  if (patch.deepUnderstandingInvite) {
    const nextInvite = {
      status: patch.deepUnderstandingInvite.status,
      ...(typeof patch.deepUnderstandingInvite.snoozedUntil === 'number'
        ? { snoozedUntil: patch.deepUnderstandingInvite.snoozedUntil }
        : {}),
    };
    if (
      nextInvite.status !== current.deepUnderstandingInvite.status
      || nextInvite.snoozedUntil !== current.deepUnderstandingInvite.snoozedUntil
    ) {
      next.deepUnderstandingInvite = nextInvite;
      changed = true;
    }
  }

  if (patch.modules) {
    for (const moduleId of DISCLOSURE_MODULE_IDS) {
      const modulePatch = patch.modules[moduleId];
      if (!modulePatch) continue;
      const existing = current.modules[moduleId];
      const updated: ModuleDisclosureEntry = { ...existing };

      if (typeof modulePatch.unlocked === 'boolean' && modulePatch.unlocked !== existing.unlocked) {
        updated.unlocked = modulePatch.unlocked;
        if (modulePatch.unlocked) {
          updated.unlockedAt = existing.unlockedAt ?? now;
          updated.source = modulePatch.source ?? existing.source ?? 'manual';
        }
        changed = true;
      }
      if (typeof modulePatch.pinnedInNav === 'boolean' && modulePatch.pinnedInNav !== existing.pinnedInNav) {
        updated.pinnedInNav = modulePatch.pinnedInNav;
        if (modulePatch.pinnedInNav && !updated.unlocked) {
          updated.unlocked = true;
          updated.unlockedAt = existing.unlockedAt ?? now;
          updated.source = modulePatch.source ?? existing.source ?? 'manual';
        }
        changed = true;
      }
      if (typeof modulePatch.seenSpotlight === 'boolean' && modulePatch.seenSpotlight !== existing.seenSpotlight) {
        updated.seenSpotlight = modulePatch.seenSpotlight;
        changed = true;
      }
      if (modulePatch.source && modulePatch.source !== updated.source) {
        updated.source = modulePatch.source;
        changed = true;
      }

      next.modules[moduleId] = updated;
    }
  }

  if (changed || !existsSync(filePath)) {
    writeWorkspaceDisclosureState(next, filePath);
  }
  return { state: next, changed };
}

export function unlockWorkspaceDisclosureModule(
  request: WorkspaceDisclosureUnlockRequest,
  filePath = resolveWorkspaceDisclosurePath(),
  now = Date.now(),
): { state: WorkspaceDisclosureState; newlyUnlocked: boolean; changed: boolean } {
  const current = readWorkspaceDisclosureState(filePath, now);
  const moduleId: DisclosureModuleId = request.module;
  const existing = current.modules[moduleId];
  const newlyUnlocked = !existing.unlocked;
  const targetPinned = request.pinInNav ?? (newlyUnlocked ? true : existing.pinnedInNav);

  if (!newlyUnlocked && existing.pinnedInNav === targetPinned) {
    return { state: current, newlyUnlocked: false, changed: false };
  }

  const next: WorkspaceDisclosureState = {
    ...current,
    modules: {
      ...current.modules,
      [moduleId]: {
        ...existing,
        unlocked: true,
        pinnedInNav: targetPinned,
        unlockedAt: existing.unlockedAt ?? now,
        source: existing.source ?? request.source ?? 'auto',
      },
    },
  };
  writeWorkspaceDisclosureState(next, filePath);
  return { state: next, newlyUnlocked, changed: true };
}

export function recordWorkspaceDisclosureActivity(
  request: WorkspaceDisclosureActivityRequest,
  filePath = resolveWorkspaceDisclosurePath(),
  now = Date.now(),
): { state: WorkspaceDisclosureState; changed: boolean } {
  const current = readWorkspaceDisclosureState(filePath, now);
  const dayKey = request.dayKey ?? formatLocalDayKey(now);
  let changed = false;

  const nextDays = current.activeDays.includes(dayKey)
    ? current.activeDays
    : [...current.activeDays, dayKey].slice(-MAX_ACTIVE_DAYS);
  if (nextDays.length !== current.activeDays.length) {
    changed = true;
  }

  const nextTurns = request.completedTurn ? current.completedTurns + 1 : current.completedTurns;
  if (nextTurns !== current.completedTurns) {
    changed = true;
  }

  const next: WorkspaceDisclosureState = {
    ...current,
    completedTurns: nextTurns,
    activeDays: nextDays,
  };

  if (changed || !existsSync(filePath)) {
    writeWorkspaceDisclosureState(next, filePath);
  }
  return { state: next, changed };
}
