import { getSqliteDatabase as db } from '../storage/sqlite/transaction.js';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** Defense in depth for copies arriving on a legacy webhook or a shared account stream. */
export function privateSignal(payload: unknown) {
  const envelope = record(payload),
    meta = record(envelope.metadata),
    data = record(envelope.data);
  if (String(envelope.type).startsWith('composio.connected_account.')) return false;
  const id = typeof meta.trigger_id === 'string' ? meta.trigger_id : '';
  const account = typeof meta.connected_account_id === 'string' ? meta.connected_account_id : '';
  if (!account && !id && meta.trigger_slug !== 'SLACK_CHANNEL_MESSAGE_RECEIVED') return false;
  if (
    id &&
    db()
      .prepare(
        `SELECT 1 FROM event_trigger_leases WHERE trigger_id=?
   UNION ALL SELECT 1 FROM event_trigger_retired WHERE trigger_id=? AND until_ms>? LIMIT 1`,
      )
      .get(id, id, Date.now())
  )
    return true;
  if (meta.trigger_slug && meta.trigger_slug !== 'SLACK_CHANNEL_MESSAGE_RECEIVED') return false;
  if (!account) return meta.trigger_slug === 'SLACK_CHANNEL_MESSAGE_RECEIVED';
  return !!db()
    .prepare("SELECT 1 FROM event_trigger_leases WHERE account=? AND (trigger_id IS NULL OR ?='' OR channel=?)")
    .get(account, id, typeof data.channel === 'string' ? data.channel : '');
}
