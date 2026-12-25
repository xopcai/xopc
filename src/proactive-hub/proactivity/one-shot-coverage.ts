import type { TaskWait } from '@xopcai/gateway-contract';

import { listActiveTaskWaits } from '../../tasks/task-wait-reader.js';
import { hasCoveringOneShotRecord } from './one-shot-repository.js';

export function isActionableOneShotWait(
  wait: TaskWait | undefined,
): wait is TaskWait & { kind: 'user_input' | 'approval' } {
  return Boolean(
    wait
    && (wait.kind === 'user_input' || wait.kind === 'approval')
    && wait.condition.type !== 'connection',
  );
}

/**
 * Returns true if an explicit one-shot follow-up governs (ownerId, taskId, waitId) —
 * including active, delivered, stopped, expired, or resolved_before_check records for that exact waitId —
 * so Proactive Hub / duplicate notifications never re-emit the same pending item as a generic alert.
 */
export function hasCoveringOneShotFollowUp(
  ownerId: string,
  taskId: string,
  waitId?: string,
): boolean {
  if (!taskId) return false;
  if (waitId) {
    return hasCoveringOneShotRecord(ownerId, taskId, waitId);
  }
  // When an event only carries taskId without waitId, check if the task has a single active actionable wait governed by a one-shot follow-up.
  const activeWaits = listActiveTaskWaits(taskId).filter(isActionableOneShotWait);
  if (activeWaits.length === 1) {
    return hasCoveringOneShotRecord(ownerId, taskId, activeWaits[0]!.id);
  }
  return false;
}
