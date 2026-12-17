import { fingerprint } from '../connectors/eventAccess.js';
import { github } from '../connectors/eventSources/github.js';
import { getSqliteDatabase as db } from '../storage/sqlite/transaction.js';
import { watchConsumer } from './connected.js';

/** Read-only PR context. These local notes have no external thread or writer capability. */
export async function readConnectedPull(id: string, assertCurrent: () => void, signal: AbortSignal) {
  const row = db()
    .prepare(
      `SELECT source FROM subscription_watch_bindings WHERE subscription_id=?
     AND json_extract(plan,'$.definition')=? AND json_extract(plan,'$.pinnedRepo') IS NOT NULL`,
    )
    .get(id, github.id);
  if (!row) return;
  const consumer = watchConsumer(id, String(row.source));
  if (!consumer || consumer.state !== 'active') throw new Error('Inactive review scope');
  const { account, plan, ctx } = consumer;
  const { openEventReader } = await import('../connectors/eventTransport.js');
  const call = await openEventReader(ctx, account, github.actions(plan.scope), assertCurrent, signal);
  const snapshot = await github.read(plan.scope, call);
  assertCurrent();
  if (!snapshot.identity.startsWith(plan.pinnedRepo + '#')) throw new Error('Changed repository');
  const head = snapshot.items.find((item) => item.id === 'head')?.version;
  return {
    head,
    version: fingerprint(snapshot),
    observations: snapshot.items.slice(-8).map((item) => ({
      id: item.id,
      version: item.version,
      text: item.text.slice(0, 600),
      partial: item.partial || item.text.length > 600,
    })),
    coverage: 'observed_only',
    mayDraftLocally: true,
  };
}
