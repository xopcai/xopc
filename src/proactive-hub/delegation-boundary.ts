/**
 * Unified delegation & background execution boundary for xopc proactivity.
 * Mirrors today-cloud's single `delegated` bit + Report Mode + "Act first, speak once"
 * behavioral contract so background discovery and explicit user follow-ups share one safety model.
 */

export type DelegationMode = 'delegated' | 'system_discovered';

const BACKGROUND_BLOCKED_WRITE_TOOL_RE = /(?:^|[_.:-])(?:send|post|create|update|delete|remove|write|edit|apply|merge|comment|publish|submit|exec|bash|shell|run_command)(?:$|[_.:-])/iu;

/**
 * "Act first, speak once": when a system-discovered proactive evaluation spawns background work
 * (task/follow-up/handover), suppress messaging the user in the same turn so we never double-push
 * ("I'm checking..." followed 1 minute later by the actual result).
 */
export function shouldSuppressSameTurnAnnouncement(input: {
  spawnedBackgroundWork: boolean;
  delegated: boolean;
}): boolean {
  if (!input.spawnedBackgroundWork) return false;
  return !input.delegated;
}

/**
 * Prevents infinite ping-pong loops where a background `task_result` or candidate is handed back
 * to the exact same Tracked Matter / Attention item that produced it.
 */
export function shouldBlockSameItemHandover(
  sourceItemId: string | undefined,
  targetItemId: string,
): boolean {
  if (!sourceItemId || !targetItemId) return false;
  return sourceItemId.trim() === targetItemId.trim();
}

/**
 * Non-waiting background tool approval gate: background proactive runs must never block waiting
 * for interactive approval or execute external write tools; reject synchronously so the model
 * degrades cleanly to a prepared draft or ask_before_apply proposal.
 */
export function isBackgroundWriteToolAllowed(
  toolName: string,
  isBackgroundTurn: boolean,
): boolean {
  if (!isBackgroundTurn) return true;
  return !BACKGROUND_BLOCKED_WRITE_TOOL_RE.test(toolName.trim());
}

/**
 * Two-state lifecycle projection (`active` | `ended`) for user-facing surfaces.
 * Keeps `needs_user` orthogonal as an attention badge instead of a third lifecycle state.
 */
export function resolveTwoStateLifecycle(
  status: string,
): 'active' | 'ended' {
  if (
    status === 'closed'
    || status === 'completed'
    || status === 'expired'
    || status === 'ended'
    || status === 'stopped'
    || status === 'cancelled'
  ) {
    return 'ended';
  }
  return 'active';
}
