import type { AutomationAction } from './types.js';

export const DEFAULT_AUTOMATION_TIMEOUT_SECONDS = 30 * 60;

export function defaultAutomationTimeoutSeconds(action: AutomationAction): number {
  if (action.kind === 'system') return 60;
  if (action.kind === 'browser_workflow') return 180;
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
