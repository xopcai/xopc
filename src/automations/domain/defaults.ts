import type { Automation, AutomationAction } from './types.js';

export const DEFAULT_AUTOMATION_TIMEOUT_SECONDS = 30 * 60;

/**
 * Returns true when an automation is owned by an internal subsystem
 * (e.g. proactivity ticks, pulse digest flush, memory reconciliation)
 * rather than explicitly created by the user.
 */
export function isSystemManagedAutomation(
  automation: Pick<Automation, 'action' | 'management'>,
): boolean {
  return Boolean(automation.management) || automation.action.kind === 'system';
}

export function isUserAutomation(
  automation: Pick<Automation, 'action' | 'management'>,
): boolean {
  return !isSystemManagedAutomation(automation);
}

export function defaultAutomationTimeoutSeconds(action: AutomationAction): number {
  if (action.kind === 'system') return 60;
  return DEFAULT_AUTOMATION_TIMEOUT_SECONDS;
}

export function resolveAutomationTimeoutSeconds(
  action: AutomationAction,
  reliability?: { executionTimeoutSeconds?: number },
): number {
  return reliability?.executionTimeoutSeconds
    ?? ('timeoutSeconds' in action ? action.timeoutSeconds : undefined)
    ?? defaultAutomationTimeoutSeconds(action);
}
