/**
 * Shared SQL predicate defining webchat sessions eligible for event subscriptions
 * and historical resource discovery (both standalone and project conversations).
 * Project isolation is enforced per subscription via `conversation_subscriptions.project_id`.
 * Keep aligned with SQLite triggers `subscription_scope_changed`
 * and `event_temporary_insert`/`event_temporary_update`.
 */
export function privateSessionEligibilitySql(
  alias: string,
  options: { excludeTemporary?: boolean } = {},
): string {
  const { excludeTemporary = true } = options;
  const base =
    `${alias}.source_channel='webchat' ` +
    `AND ${alias}.status IN ('active','pinned') AND ${alias}.hidden_from_session_list=0 ` +
    `AND ${alias}.parent_conversation_id IS NULL`;
  if (!excludeTemporary) return base;
  return (
    `${base} AND NOT EXISTS (` +
    `SELECT 1 FROM session_config cfg WHERE cfg.conversation_id=${alias}.conversation_id ` +
    `AND cfg.user_context_mode='temporary')`
  );
}
