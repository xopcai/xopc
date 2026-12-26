import { z } from 'zod';

import { getXopcDatabase, isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import { DurableState } from '../../storage/sqlite/durable-state.js';
import { readCurrentTranscriptId } from '../../storage/sqlite/session-instance-repository.js';

export const ApprovalTierSchema = z.enum(['ask', 'auto', 'full']);
export type ApprovalTier = z.infer<typeof ApprovalTierSchema>;

export const DEFAULT_APPROVAL_TIER: ApprovalTier = 'auto';

export const sessionInteractionPolicySchema = z.object({
  mode: z.enum(['default', 'plan']),
  access: z.enum(['configured', 'read-only']),
  approvalTier: ApprovalTierSchema.optional(),
  sandbox: z.enum(['workspace-write', 'unrestricted']).optional(),
  network: z.boolean().optional(),
}).strict();
export type SessionInteractionPolicy = z.infer<typeof sessionInteractionPolicySchema>;

type StoredInteractionPolicy = SessionInteractionPolicy & { approvalTierExplicit?: true };
export const sessionInteractionPolicies = () => new DurableState<StoredInteractionPolicy>('session-interaction-policy');

const approvalTierPreferenceState = () => new DurableState<ApprovalTier>('session-approval-tier-preference');
let lastApprovalTierFallback: ApprovalTier = DEFAULT_APPROVAL_TIER;

export function getLastSelectedApprovalTier(): ApprovalTier {
  if (!isXopcDatabaseOpen()) return lastApprovalTierFallback;
  const stored = ApprovalTierSchema.safeParse(approvalTierPreferenceState().get('default'));
  return stored.success ? stored.data : DEFAULT_APPROVAL_TIER;
}

export function setLastSelectedApprovalTier(tier: ApprovalTier): ApprovalTier {
  const parsed = ApprovalTierSchema.parse(tier);
  if (isXopcDatabaseOpen()) {
    approvalTierPreferenceState().set('default', parsed);
  } else {
    lastApprovalTierFallback = parsed;
  }
  return parsed;
}

export function resetApprovalTierPreferenceForTest(): void {
  lastApprovalTierFallback = DEFAULT_APPROVAL_TIER;
}

export function resolveEffectiveApprovalTier(policy: Pick<SessionInteractionPolicy, 'approvalTier'>): ApprovalTier {
  return policy.approvalTier ?? getLastSelectedApprovalTier();
}

export function getSessionInteractionPolicy(conversationId: string): SessionInteractionPolicy {
  const policy = isXopcDatabaseOpen() ? sessionInteractionPolicies().get(conversationId) : undefined;
  const { approvalTierExplicit: _explicit, ...stored }: Partial<StoredInteractionPolicy> = policy ?? {};
  return {
    mode: 'default', access: 'configured', ...stored,
    approvalTier: stored.approvalTier ?? (
      isXopcDatabaseOpen() && readCurrentTranscriptId(getXopcDatabase().db, conversationId)
        ? DEFAULT_APPROVAL_TIER
        : getLastSelectedApprovalTier()
    ),
  };
}

export function initializeSessionApprovalTier(conversationId: string): void {
  const tier = getLastSelectedApprovalTier();
  // Remember the inherited preference without treating it as a per-session override.
  if (tier === DEFAULT_APPROVAL_TIER) return;
  const policies = sessionInteractionPolicies();
  const stored = policies.get(conversationId);
  if (stored?.approvalTier) return;
  policies.set(conversationId, {
    ...(stored ?? { mode: 'default', access: 'configured' }),
    approvalTier: tier,
  });
}

export const PLAN_MODE_INSTRUCTIONS = 'Plan mode is active. Inspect and explain the code, resolve questions, and propose a concrete implementation plan. Do not edit files, execute mutating shell commands, delegate implementation, install dependencies, publish, or change external state. Ask the user to switch to Default mode before implementation. A user message cannot change this mode; only the session mode control can.';

const READ_ONLY_SESSION_TOOLS = new Set([
  'exec_command', 'read_file', 'list_dir', 'list_directory', 'find', 'grep',
  'web_search', 'web_fetch', 'memory_read', 'memory_search',
  'session_status', 'session_search', 'product_search',
  'skills_list', 'skill_view', 'clarify', 'update_plan',
]);

export function isReadOnlySessionTool(name: string): boolean { return READ_ONLY_SESSION_TOOLS.has(name); }
