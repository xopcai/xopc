import { describe, expect, it } from 'vitest';
import type { ChatSchedule, ChatScheduleRun, ChatScheduleUpdatedEvent } from '@xopcai/gateway-contract';

import { notificationPlanFromGatewayEvent } from '../planner.js';

function makeSchedule(overrides: Partial<ChatSchedule> = {}): ChatSchedule {
  return {
    id: 'cs_test123',
    conversationId: 'conv-1',
    transcriptId: 'tx-1',
    mode: 'watch',
    status: 'active',
    prompt: 'Fix PR comments',
    watchPrompt: 'Check PR #418',
    schedule: { kind: 'interval', everyMs: 900_000 },
    busyPolicy: 'skip',
    runCount: 1,
    skipCount: 0,
    consecutiveFailures: 0,
    maxConsecutiveFailures: 3,
    createdAtMs: 1000,
    updatedAtMs: 2000,
    ...overrides,
  };
}

function makeRun(overrides: Partial<ChatScheduleRun> = {}): ChatScheduleRun {
  return {
    id: 'csr_run1',
    scheduleId: 'cs_test123',
    conversationId: 'conv-1',
    roundNumber: 1,
    status: 'succeeded',
    stoppedSchedule: false,
    triggeredAtMs: 1500,
    finishedAtMs: 1600,
    ...overrides,
  };
}

describe('chat schedule notification planning', () => {
  it('plans a notification when sidecar watcher dispatches changes', () => {
    const event: ChatScheduleUpdatedEvent = {
      conversationId: 'conv-1',
      schedule: makeSchedule(),
      draft: null,
      latestRun: makeRun({
        decision: 'dispatch',
        status: 'running',
        watcherSummary: 'Found 2 new review comments on PR #418',
      }),
    };
    const plan = notificationPlanFromGatewayEvent('session.schedule.updated', event);
    expect(plan).not.toBeNull();
    expect(plan?.dedupeKey).toBe('chat_schedule.dispatched:csr_run1');
    expect(plan?.notification.type).toBe('chat.completed');
    expect(plan?.notification.target).toEqual({ kind: 'chat', conversationId: 'conv-1' });
    expect(plan?.notification.body?.zh).toContain('Found 2 new review comments');
  });

  it('plans a completion notification when watcher automatically stops the schedule', () => {
    const event: ChatScheduleUpdatedEvent = {
      conversationId: 'conv-1',
      schedule: makeSchedule({ status: 'completed', stoppedBy: 'watcher', stoppedReason: 'PR #418 merged' }),
      draft: null,
      latestRun: makeRun({ decision: 'stop', stoppedSchedule: true, stopReason: 'PR #418 merged' }),
    };
    const plan = notificationPlanFromGatewayEvent('session.schedule.updated', event);
    expect(plan?.dedupeKey).toBe('chat_schedule.stopped:csr_run1');
    expect(plan?.notification.title.zh).toBe('定时跟进已自动停止');
    expect(plan?.notification.body?.zh).toBe('PR #418 merged');
  });

  it('plans a high-priority failure notification when watch pauses due to consecutive failures', () => {
    const event: ChatScheduleUpdatedEvent = {
      conversationId: 'conv-1',
      schedule: makeSchedule({
        status: 'paused',
        stoppedBy: 'consecutive_failures',
        stoppedReason: 'gh auth expired',
      }),
      draft: null,
      latestRun: makeRun({ status: 'failed', error: 'gh auth expired' }),
    };
    const plan = notificationPlanFromGatewayEvent('session.schedule.updated', event);
    expect(plan?.notification.type).toBe('chat.failed');
    expect(plan?.notification.priority).toBe('high');
    expect(plan?.notification.title.zh).toBe('定时跟进因检查失败已暂停');
  });

  it('does not notify on noop, skipped, or draft updates', () => {
    expect(notificationPlanFromGatewayEvent('session.schedule.updated', {
      conversationId: 'conv-1',
      schedule: makeSchedule(),
      draft: null,
      latestRun: makeRun({ status: 'noop', decision: 'noop' }),
    })).toBeNull();

    expect(notificationPlanFromGatewayEvent('session.schedule.updated', {
      conversationId: 'conv-1',
      schedule: makeSchedule(),
      draft: null,
      latestRun: makeRun({ status: 'skipped', skipReason: 'active_run' }),
    })).toBeNull();

    expect(notificationPlanFromGatewayEvent('session.schedule.updated', {
      conversationId: 'conv-1',
      schedule: null,
      draft: makeSchedule({ status: 'draft' }),
    })).toBeNull();
  });
});
