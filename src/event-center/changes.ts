import { afterSqliteCommit } from '../storage/sqlite/transaction.js';

const subscribers = new Set<(conversationId: string) => void>();
const wakeListeners = new Set<() => void>();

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

export function onDeliveryWake(listener: () => void) {
  wakeListeners.add(listener);
  return () => { wakeListeners.delete(listener); };
}

export function wakeDelivery() {
  for (const listener of wakeListeners) listener();
}

export function wakeDeliveryAfterCommit() {
  afterSqliteCommit(() => wakeDelivery());
}
