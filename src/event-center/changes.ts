import { afterSqliteCommit } from '../storage/sqlite/transaction.js';

const subscribers = new Set<(conversationId: string) => void>();

export function onSubscriptionsChanged(listener: (conversationId: string) => void) {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
}

export function subscriptionsChanged(conversationId: string) {
  for (const listener of subscribers) listener(conversationId);
}

export function subscriptionsChangedAfterCommit(conversationId: string) {
  afterSqliteCommit(() => subscriptionsChanged(conversationId));
}
