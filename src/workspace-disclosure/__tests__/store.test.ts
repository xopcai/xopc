import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  patchWorkspaceDisclosureState,
  readWorkspaceDisclosureState,
  recordWorkspaceDisclosureActivity,
  unlockWorkspaceDisclosureModule,
} from '../store.js';

describe('workspace disclosure store', () => {
  let tempDir: string;
  let filePath: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'xopc-disclosure-'));
    filePath = join(tempDir, 'workspace-disclosure.json');
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('defaults to focused preset with all progressive modules locked', () => {
    const state = readWorkspaceDisclosureState(filePath, 1_700_000_000_000);
    expect(state.version).toBe(1);
    expect(state.preset).toBe('focused');
    expect(state.completedTurns).toBe(0);
    expect(state.deepUnderstandingInvite.status).toBe('pending');
    expect(state.modules.calendar.unlocked).toBe(false);
    expect(state.modules.space.pinnedInNav).toBe(false);
  });

  it('recovers cleanly with default state when persisted JSON is corrupt', () => {
    writeFileSync(filePath, '{corrupt json', 'utf-8');
    const state = readWorkspaceDisclosureState(filePath, 1_700_000_000_000);
    expect(state.preset).toBe('focused');
    expect(state.modules.tasks.unlocked).toBe(false);
  });

  it('unlocks modules idempotently and supports unpinning without losing unlock state', () => {
    const first = unlockWorkspaceDisclosureModule({ module: 'space', source: 'auto' }, filePath, 1000);
    expect(first.newlyUnlocked).toBe(true);
    expect(first.changed).toBe(true);
    expect(first.state.modules.space).toMatchObject({
      unlocked: true,
      pinnedInNav: true,
      unlockedAt: 1000,
      source: 'auto',
    });

    const repeat = unlockWorkspaceDisclosureModule({ module: 'space', source: 'auto' }, filePath, 2000);
    expect(repeat.newlyUnlocked).toBe(false);
    expect(repeat.changed).toBe(false);

    const unpinned = patchWorkspaceDisclosureState(
      { modules: { space: { pinnedInNav: false } } },
      filePath,
      3000,
    );
    expect(unpinned.changed).toBe(true);
    expect(unpinned.state.modules.space.unlocked).toBe(true);
    expect(unpinned.state.modules.space.pinnedInNav).toBe(false);
  });

  it('switches presets, records activity turns/days, and resets cleanly', () => {
    const switched = patchWorkspaceDisclosureState({ preset: 'standard' }, filePath, 1000);
    expect(switched.state.preset).toBe('standard');

    const turn1 = recordWorkspaceDisclosureActivity({ completedTurn: true, dayKey: '2026-12-04' }, filePath, 2000);
    const turn2 = recordWorkspaceDisclosureActivity({ completedTurn: true, dayKey: '2026-12-05' }, filePath, 3000);
    expect(turn1.state.completedTurns).toBe(1);
    expect(turn2.state.completedTurns).toBe(2);
    expect(turn2.state.activeDays).toContain('2026-12-04');
    expect(turn2.state.activeDays).toContain('2026-12-05');

    const snoozed = patchWorkspaceDisclosureState(
      { deepUnderstandingInvite: { status: 'snoozed', snoozedUntil: 9_999_999 } },
      filePath,
      4000,
    );
    expect(snoozed.state.deepUnderstandingInvite).toEqual({ status: 'snoozed', snoozedUntil: 9_999_999 });

    const reset = patchWorkspaceDisclosureState({ reset: true }, filePath, 5000);
    expect(reset.state.preset).toBe('focused');
    expect(reset.state.completedTurns).toBe(0);
    expect(reset.state.deepUnderstandingInvite.status).toBe('pending');
  });
});
