import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { upsertUnderstandingSourceGrant } from '../../user-context/sources/repository.js';
import {
  applyUserProfilePatch,
  createPriorityWindow,
  createUserGoal,
  deleteUserModelObservationsForGrant,
  getUserProfileSnapshot,
  getUserTimezone,
  listPriorityWindows,
  listUserGoals,
  listUserModelObservations,
  recordUserModelObservation,
} from '../index.js';

describe('user model foundation', () => {
  beforeEach(() => {
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
  });

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
  });

  it('persists, updates, and clears structured profile fields', () => {
    const saved = applyUserProfilePatch({ callName: 'Mic', role: 'Founder', timezone: 'Asia/Shanghai' });
    expect(saved).toMatchObject({ callName: 'Mic', role: 'Founder', timezone: 'Asia/Shanghai' });
    expect(getUserTimezone()).toBe('Asia/Shanghai');

    applyUserProfilePatch({ role: '' });
    expect(getUserProfileSnapshot()).toEqual({ callName: 'Mic', timezone: 'Asia/Shanghai' });
  });

  it('manages goals and bounded priority windows', () => {
    const goal = createUserGoal({
      title: 'Ship release',
      desiredOutcome: 'Ship v2 cleanly.',
      scope: { type: 'global' },
      now: 1_000,
    });
    const priority = createPriorityWindow({
      targetType: 'goal',
      targetId: goal.id,
      rank: 'primary',
      urgency: 0.9,
      scope: { type: 'global' },
      validFrom: 1_000,
      validTo: 5_000,
      now: 1_000,
    });
    expect(listUserGoals()).toEqual([expect.objectContaining({ id: goal.id, title: 'Ship release' })]);
    expect(listPriorityWindows()).toEqual([expect.objectContaining({ id: priority.id, targetId: goal.id })]);
  });

  it('records, lists, and deletes grant-scoped observations', () => {
    const grant = upsertUnderstandingSourceGrant({
      sourceKey: 'connector-account:calendar',
      adapterId: 'connector:googlecalendar',
      category: 'calendar',
      platform: 'all',
      displayName: 'Calendar',
      accessMode: 'continuous',
      retentionPolicy: 'bounded_raw',
      processingPolicy: 'local_only',
      config: {},
    });
    const observation = recordUserModelObservation({
      domain: 'behavior',
      type: 'focus_window',
      subject: { type: 'user', id: 'self' },
      value: { period: 'morning' },
      context: { source: 'calendar' },
      sensitivityCategories: [],
      ownerAttribution: 'user',
      observedAt: 1_700,
      sourceGrantId: grant.id,
      sourceItemId: 'event-1',
    });
    expect(listUserModelObservations({ domain: 'behavior' })).toEqual([observation]);
    expect(deleteUserModelObservationsForGrant(grant.id)).toBe(1);
    expect(listUserModelObservations({ domain: 'behavior' })).toEqual([]);
  });
});
