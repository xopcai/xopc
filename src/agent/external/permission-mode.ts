import type { ExternalAgentExecution, ExternalPermissionMode } from '../../agent-config/schema.js';
import {
  sessionInteractionPolicies,
  type ApprovalTier,
  type SessionInteractionPolicy,
} from '../session/interaction-policy-state.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';

export const DEFAULT_EXTERNAL_PERMISSION_MODE: ExternalPermissionMode = 'full_access';

export function mapApprovalTierToExternalPermissionMode(tier: ApprovalTier): ExternalPermissionMode {
  if (tier === 'ask') return 'ask';
  if (tier === 'full') return 'full_access';
  return 'auto_edit';
}

export function mapExternalPermissionModeToApprovalTier(mode: ExternalPermissionMode): ApprovalTier {
  if (mode === 'ask') return 'ask';
  if (mode === 'full_access') return 'full';
  return 'auto';
}

/**
 * Resolve the approval tier to display for an external agent session.
 * Explicit per-session overrides win; otherwise follow the agent's configured
 * `execution.permissionMode` (defaulting to `'full_access'` -> `'full'`).
 */
export function resolveExternalDisplayApprovalTier(params: {
  conversationId: string;
  sessionPolicy: SessionInteractionPolicy;
  execution: Pick<ExternalAgentExecution, 'permissionMode'>;
}): ApprovalTier {
  const { conversationId, sessionPolicy, execution } = params;
  const stored = isXopcDatabaseOpen() ? sessionInteractionPolicies().get(conversationId) : undefined;
  // Historical records have no provenance. Never infer an override from a copied preference.
  if (stored?.approvalTierExplicit && stored.approvalTier && stored.approvalTier === sessionPolicy.approvalTier) {
    return stored.approvalTier;
  }
  return mapExternalPermissionModeToApprovalTier(execution.permissionMode ?? DEFAULT_EXTERNAL_PERMISSION_MODE);
}

/**
 * Resolve the effective permission mode for an external runtime turn.
 *
 * Precedence:
 * 1. Plan / read-only session mode always tightens to `'ask'`.
 * 2. An explicit per-session `approvalTier` override governs directly (`ask` -> `'ask'`, `auto` -> `'auto_edit'`, `full` -> `'full_access'`).
 * 3. Otherwise, follow the external agent's configured `execution.permissionMode` (default `'full_access'`).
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
  return execution.permissionMode ?? DEFAULT_EXTERNAL_PERMISSION_MODE;
}
