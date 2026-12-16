import { getActiveClarification, supersedeActiveClarification } from '../storage/sqlite/clarification-wait-repository.js';

export const BROWSER_NAVIGATION_APPROVAL_PREFIX = 'browser-navigate:';
export const BROWSER_ACTION_APPROVAL_PREFIX = 'browser-action:';

export interface BrowserActionApproval {
  operation: 'Submit form' | 'Upload files' | 'Fill saved login';
  destination: string;
  fingerprint: string;
  summary: string;
}

export function activeBrowserApproval(conversationId: string, runId?: string) {
  const wait = getActiveClarification(conversationId);
  return wait?.kind === 'approval' && [BROWSER_NAVIGATION_APPROVAL_PREFIX, BROWSER_ACTION_APPROVAL_PREFIX].some(prefix => wait.originToolCallId.startsWith(prefix))
    && (!runId || wait.originRunId === runId) && (wait.expiresAt === undefined || wait.expiresAt > Date.now()) ? wait : undefined;
}

export function cancelBrowserApproval(conversationId: string, runId?: string): void {
  if (runId && activeBrowserApproval(conversationId, runId)) supersedeActiveClarification(conversationId);
}
