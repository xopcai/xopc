import { getActiveClarification, supersedeActiveClarification } from '../storage/sqlite/clarification-wait-repository.js';

export const BROWSER_NAVIGATION_APPROVAL_PREFIX = 'browser-navigate:';
export const BROWSER_ACTION_APPROVAL_PREFIX = 'browser-action:';
export const BROWSER_VAULT_AUTO_SCOPE_PREFIX = 'vault_auto:';

export type BrowserApprovalOutcome = 'approved' | 'waiting' | 'denied';

export interface NormalizedViewportRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserActionApproval {
  operation: 'Submit form' | 'Upload files' | 'Fill saved login';
  destination: string;
  fingerprint: string;
  summary: string;
  /** Optional normalized [0, 1] viewport bounding box of the target control for anchored approval UI. */
  targetRect?: NormalizedViewportRect;
  /** Vault credential ID when operation === 'Fill saved login'. */
  vaultCredentialId?: string;
  /** True when the approval prompt may offer upgrading this credential to policy='auto'. */
  allowAlwaysAuto?: boolean;
}

const approvalRects = new Map<string, NormalizedViewportRect>();
const MAX_APPROVAL_RECTS = 64;

export function rememberBrowserApprovalRect(approvalKey: string, rect?: NormalizedViewportRect): void {
  if (!approvalKey || !rect) return;
  if (approvalRects.size >= MAX_APPROVAL_RECTS) {
    const oldest = approvalRects.keys().next().value;
    if (oldest) approvalRects.delete(oldest);
  }
  approvalRects.set(approvalKey, rect);
}

export function getBrowserApprovalRect(approvalKey?: string): NormalizedViewportRect | undefined {
  return approvalKey ? approvalRects.get(approvalKey) : undefined;
}

export function clearBrowserApprovalRect(approvalKey?: string): void {
  if (approvalKey) approvalRects.delete(approvalKey);
}

export function activeBrowserApproval(conversationId: string, runId?: string) {
  const wait = getActiveClarification(conversationId);
  return wait?.kind === 'approval' && [BROWSER_NAVIGATION_APPROVAL_PREFIX, BROWSER_ACTION_APPROVAL_PREFIX].some(prefix => wait.originToolCallId.startsWith(prefix))
    && (!runId || wait.originRunId === runId) && (wait.expiresAt === undefined || wait.expiresAt > Date.now()) ? wait : undefined;
}

export function cancelBrowserApproval(conversationId: string, runId?: string): void {
  const wait = runId ? activeBrowserApproval(conversationId, runId) : undefined;
  if (wait) {
    clearBrowserApprovalRect(wait.approvalKey);
    supersedeActiveClarification(conversationId);
  }
}
