import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeXopcDatabase, openXopcDatabase } from '../../storage/sqlite/index.js';
import {
  buildEventDeliveryDedupeKey,
  buildTaskDeliveryDedupeKey,
  buildTaskSubjectKey,
  hasDeliveredDedupeKey,
  isProactiveSubjectStopped,
  proactiveDeliveryGovernor,
  recordDeliveredDedupeKey,
  resumeProactiveSubject,
  stopProactiveSubject,
} from '../proactivity/delivery-governor.js';

describe('ProactiveDeliveryGovernor cross-surface dedupe and unified stop', () => {
  beforeEach(() => {
    openXopcDatabase(':memory:');
  });

  afterEach(() => {
    closeXopcDatabase();
  });

  it('prevents duplicate delivery across Morning Briefing, Hub, and Personal using a shared dedupeKey', () => {
    const ownerId = 'local-owner';
    const now = 1_760_000_000_000;
    const dedupeKey = buildTaskDeliveryDedupeKey('task-42', 'v1');

    expect(hasDeliveredDedupeKey(ownerId, dedupeKey, now)).toBe(false);
    recordDeliveredDedupeKey(ownerId, dedupeKey, 'morning_briefing', now);
    expect(hasDeliveredDedupeKey(ownerId, dedupeKey, now + 60_000)).toBe(true);

    const gate = proactiveDeliveryGovernor.check({
      ownerId,
      conversationId: 'conv-personal',
      authority: 'user_explicit',
      config: {} as never,
      isAvailable: () => true,
      now: now + 60_000,
      dedupeKey,
    });
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) {
      expect(gate.reason).toBe('duplicate_delivery');
    }

    // Expired dedupe entries (>7 days) do not block permanently
    expect(hasDeliveredDedupeKey(ownerId, dedupeKey, now + 8 * 86_400_000)).toBe(false);
  });

  it('honors unified subject stop/resume across surfaces before any delivery check', () => {
    const ownerId = 'local-owner';
    const subjectKey = buildTaskSubjectKey('task-99');
    const eventKey = buildEventDeliveryDedupeKey('evt-1');
    const now = 1_760_000_000_000;

    expect(isProactiveSubjectStopped(ownerId, subjectKey)).toBe(false);
    stopProactiveSubject(ownerId, subjectKey, 'User muted from delivery card', now);
    expect(isProactiveSubjectStopped(ownerId, subjectKey)).toBe(true);

    const gate = proactiveDeliveryGovernor.check({
      ownerId,
      conversationId: 'conv-personal',
      authority: 'user_explicit',
      config: {} as never,
      isAvailable: () => true,
      now,
      dedupeKey: eventKey,
      subjectKey,
    });
    expect(gate.allowed).toBe(false);
    if (!gate.allowed) {
      expect(gate.reason).toBe('subject_stopped');
    }

    resumeProactiveSubject(ownerId, subjectKey);
    expect(isProactiveSubjectStopped(ownerId, subjectKey)).toBe(false);
  });
});
