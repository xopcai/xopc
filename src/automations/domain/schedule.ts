import { computeNextScheduleRunAtMs, timerDelayUntil } from '../../infra/schedule-rule.js';
import type { Automation } from './types.js';

export { computeNextScheduleRunAtMs, timerDelayUntil };

export function computeNextAutomationRunAtMs(
  automation: Pick<Automation, 'enabled' | 'trigger'>,
  fromMs = Date.now(),
): number | undefined {
  if (!automation.enabled || automation.trigger.kind !== 'schedule') {
    return undefined;
  }
  return computeNextScheduleRunAtMs(automation.trigger.schedule, fromMs);
}
