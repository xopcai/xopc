import { getSqliteDatabase as db } from '../storage/sqlite/transaction.js';

// Only the host installation owns these capabilities. Never retain credentials here.
export type LegacyScope = {
  kind: 'slack' | 'github' | 'gmail';
  resource: string;
  url: string;
  repositoryId?: number;
  login?: string;
  slack?: { team: string; channel: string; owner: string };
  mail?: { thread: string; address: string };
};
export const followupScopes = new Map<string, LegacyScope>();
export function hasReviewAccess(id: string, resource: string) {
  return db()
    .prepare('SELECT source FROM subscription_selectors WHERE subscription_id=?')
    .all(id)
    .some((x) => {
      const scope = followupScopes.get(String(x.source));
      return scope?.resource === resource && !!scope.repositoryId;
    });
}
export function isWithdrawn(source: string, payload: Record<string, unknown>) {
  return followupScopes.get(source)?.kind === 'slack' && payload.action === 'withdrawn';
}
export function incompleteMail(source: string, payload: Record<string, unknown>) {
  return followupScopes.get(source)?.kind === 'gmail' && !!payload.incomplete;
}
