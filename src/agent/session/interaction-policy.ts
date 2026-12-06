import { clearSessionApprovalGrants } from '../authorization/approval-memory.js';
import { clearExternalSessionApprovals } from '../external/approval-memory.js';
import { isEmbeddedRunActive } from '../embedded/runs.js';
import { revokeExternalSessionMcpGrant } from '../external/mcp-bridge.js';
import { hasActiveExternalTurn } from '../external/turn-runner.js';
import { commandRegistry } from '../commands/command-registry.js';
import { listChildRuns } from '../orchestration/child-run-monitor.js';
import { getActiveClarification } from '../../storage/sqlite/clarification-wait-repository.js';
import {
  getLastSelectedApprovalTier,
  getSessionInteractionPolicy,
  resolveEffectiveApprovalTier,
  sessionInteractionPolicies,
  sessionInteractionPolicySchema,
  setLastSelectedApprovalTier,
} from './interaction-policy-state.js';
import type { ApprovalTier, SessionInteractionPolicy } from './interaction-policy-state.js';

export {
  ApprovalTierSchema,
  DEFAULT_APPROVAL_TIER,
  getLastSelectedApprovalTier,
  getSessionInteractionPolicy,
  PLAN_MODE_INSTRUCTIONS,
  resolveEffectiveApprovalTier,
  sessionInteractionPolicySchema,
  setLastSelectedApprovalTier,
} from './interaction-policy-state.js';
export type { ApprovalTier, SessionInteractionPolicy } from './interaction-policy-state.js';

const TIER_RANK: Record<ApprovalTier, number> = {
  ask: 1,
  auto: 2,
  full: 3,
};

function assertSessionIdleForPolicyChange(conversationId: string): void {
  const pending = getActiveClarification(conversationId);
  if (pending?.kind === 'approval' && (pending.expiresAt === undefined || pending.expiresAt > Date.now())) {
    throw new Error('Resolve or cancel the pending approval before changing mode or permissions.');
  }
  if (isEmbeddedRunActive(conversationId)
    || hasActiveExternalTurn(conversationId)
    || commandRegistry().list(conversationId).some(job => job.status === 'running')
    || listChildRuns(conversationId).some(child => child.status === 'running')) {
    throw new Error('Stop the active run, background jobs and subagents before changing mode or permissions.');
  }
}

export function setSessionInteractionPolicy(
  conversationId: string,
  value: SessionInteractionPolicy,
  options: { updateDefaultTier?: boolean } = {},
): SessionInteractionPolicy {
  const parsed = sessionInteractionPolicySchema.parse(value);
  assertSessionIdleForPolicyChange(conversationId);
  const previous = getSessionInteractionPolicy(conversationId);
  const nextTier = parsed.approvalTier ?? previous.approvalTier ?? getLastSelectedApprovalTier();
  const next: SessionInteractionPolicy = {
    ...parsed,
    ...(parsed.approvalTier !== undefined || sessionInteractionPolicies().get(conversationId)?.approvalTier
      ? { approvalTier: nextTier }
      : {}),
  };
  sessionInteractionPolicies().set(conversationId, next);
  if (parsed.approvalTier && options.updateDefaultTier !== false) {
    setLastSelectedApprovalTier(parsed.approvalTier);
  }
  const prevTier = resolveEffectiveApprovalTier(previous);
  const downgraded = TIER_RANK[nextTier] < TIER_RANK[prevTier]
    || next.mode === 'plan'
    || next.access === 'read-only';
  if (downgraded) {
    clearSessionApprovalGrants(conversationId);
    clearExternalSessionApprovals(conversationId);
  }
  revokeExternalSessionMcpGrant(conversationId);
  return { ...next, approvalTier: nextTier };
}

export function setSessionApprovalTier(conversationId: string, tier: ApprovalTier): SessionInteractionPolicy {
  const current = getSessionInteractionPolicy(conversationId);
  return setSessionInteractionPolicy(conversationId, {
    ...current,
    approvalTier: tier,
  });
}

/** Read-only commands use the native OS boundary; discovery and delegation remain disabled. */
const READ_ONLY_SESSION_TOOLS = new Set([
  'exec_command', 'managed_job', 'read_file', 'list_dir', 'list_directory', 'find', 'grep',
  'web_search', 'web_fetch', 'knowledge_search', 'knowledge_get',
  'session_status', 'session_search', 'session_recall', 'product_search', 'user_context_search', 'user_context_get',
  'skills_list', 'skill_view', 'tool_manual', 'clarify', 'update_plan', 'workbook_read',
]);

export function isReadOnlySessionTool(name: string): boolean { return READ_ONLY_SESSION_TOOLS.has(name); }
