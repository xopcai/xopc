import type { ExternalAgentExecution, ExternalPermissionMode } from '../../agent-config/schema.js';
import {
  resolveEffectiveApprovalTier,
  sessionInteractionPolicies,
  type ApprovalTier,
  type SessionInteractionPolicy,
} from '../session/interaction-policy-state.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';

const PERMISSION_RANK: Record<ExternalPermissionMode, number> = {
  ask: 0,
  auto_edit: 1,
  full_access: 2,
};

export function mapApprovalTierToExternalPermissionMode(tier: ApprovalTier): ExternalPermissionMode {
  if (tier === 'ask') return 'ask';
  if (tier === 'full') return 'full_access';
  return 'auto_edit';
}

/**
 * Resolve the effective permission mode for an external runtime turn.
 *
 * Precedence:
 * 1. Plan / read-only session mode always tightens to `'ask'`.
 * 2. An explicit per-session `approvalTier` override governs directly (`ask` -> `'ask'`, `auto` -> `'auto_edit'`, `full` -> `'full_access'`).
 * 3. Otherwise, follow the session's effective `approvalTier` (matching what the composer displays),
 *    while preserving any stricter per-agent `execution.permissionMode` ceiling.
 */
export function resolveExternalPermissionMode(params: {
  conversationId: string;
  sessionPolicy: SessionInteractionPolicy;
  execution: Pick<ExternalAgentExecution, 'permissionMode'>;
}): ExternalPermissionMode {
  const { conversationId, sessionPolicy, execution } = params;
  if (sessionPolicy.mode === 'plan' || sessionPolicy.access === 'read-only') {
    return 'ask';
  }
  const stored = isXopcDatabaseOpen() ? sessionInteractionPolicies().get(conversationId) : undefined;
  // Historical records have no provenance. Never infer an override from a copied preference.
  if (stored?.approvalTierExplicit && stored.approvalTier && stored.approvalTier === sessionPolicy.approvalTier) {
    return mapApprovalTierToExternalPermissionMode(stored.approvalTier);
  }
  const effectiveTier = resolveEffectiveApprovalTier(sessionPolicy);
  const tierMode = mapApprovalTierToExternalPermissionMode(effectiveTier);
  const configuredMode = execution.permissionMode;
  if (configuredMode && PERMISSION_RANK[configuredMode] < PERMISSION_RANK[tierMode]) {
    return configuredMode;
  }
  return tierMode;
}
