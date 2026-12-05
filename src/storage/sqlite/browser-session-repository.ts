import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { ResolvedGatewayAuth } from '../../gateway/auth.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from './transaction.js';

export const BROWSER_SESSION_TTL_MS = 30 * 24 * 3_600_000;
const TUNNEL_BROWSER_IDLE_TTL_MS = 7 * 24 * 3_600_000;
const TUNNEL_BROWSER_MAX_TTL_MS = 30 * 24 * 3_600_000;
const TUNNEL_BROWSER_RENEWAL_INTERVAL_MS = 3_600_000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
export function browserSessionFingerprint(auth: ResolvedGatewayAuth, tunnelOrigin?: string): string | null {
  const credential = auth.mode === 'token' ? auth.token : auth.mode === 'password' ? auth.password : undefined;
  if (!credential) return null;
  // An existing limited-access cookie must be paired again before it can authenticate as the owner.
  return tunnelOrigin
    ? `tunnel:${digest(JSON.stringify([auth.mode, credential, tunnelOrigin, 'owner']))}`
    : digest(JSON.stringify([auth.mode, credential]));
}
export class BrowserSessionLimitError extends Error {
  constructor() { super('Browser session limit reached'); }
}
export function createBrowserSession(auth: ResolvedGatewayAuth, replacedSessionId?: string, tunnelOrigin?: string) {
  const authFingerprint = browserSessionFingerprint(auth, tunnelOrigin);
  if (!authFingerprint) throw new Error('Browser sessions require Gateway credentials');
  const sessionId = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAt = now + (tunnelOrigin ? TUNNEL_BROWSER_IDLE_TTL_MS : BROWSER_SESSION_TTL_MS);
  runSqliteWriteTransaction((db) => {
    db.prepare(`DELETE FROM browser_sessions WHERE expires_at <= ?
      OR ((auth_fingerprint LIKE 'tunnel:%') = ? AND auth_fingerprint <> ?)`)
      .run(now, tunnelOrigin ? 1 : 0, authFingerprint);
    if (replacedSessionId) db.prepare('DELETE FROM browser_sessions WHERE session_id = ? AND auth_fingerprint = ?').run(replacedSessionId, authFingerprint);
    const count = db.prepare('SELECT count(*) AS count FROM browser_sessions WHERE auth_fingerprint = ?').get(authFingerprint) as { count: number };
    if (count.count >= 32) throw new BrowserSessionLimitError();
    db.prepare('INSERT INTO browser_sessions (session_id, token_hash, auth_fingerprint, created_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(sessionId, digest(token), authFingerprint, now, expiresAt);
  });
  return { sessionId, token, expiresAt };
}
export function authenticateBrowserSession(token: string, auth: ResolvedGatewayAuth, tunnelOrigin?: string): { sessionId: string; expiresAt: number; renewed: boolean } | null {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const now = Date.now();
  const row = getSqliteDatabase().prepare('SELECT session_id, created_at, expires_at FROM browser_sessions WHERE token_hash = ? AND auth_fingerprint = ? AND expires_at > ?')
    .get(digest(token), browserSessionFingerprint(auth, tunnelOrigin), now) as { session_id: string; created_at: number; expires_at: number } | undefined;
  if (!row) return null;
  const renewalExpiry = tunnelOrigin
    ? Math.min(now + TUNNEL_BROWSER_IDLE_TTL_MS, row.created_at + TUNNEL_BROWSER_MAX_TTL_MS)
    : now + BROWSER_SESSION_TTL_MS;
  const renewed = tunnelOrigin
    ? renewalExpiry - row.expires_at >= TUNNEL_BROWSER_RENEWAL_INTERVAL_MS
    : row.expires_at < now + 7 * 24 * 3_600_000;
  const expiresAt = renewed ? renewalExpiry : row.expires_at;
  if (renewed) getSqliteDatabase().prepare('UPDATE browser_sessions SET expires_at = ? WHERE session_id = ?').run(expiresAt, row.session_id);
  return { sessionId: row.session_id, expiresAt, renewed };
}
export function isBrowserSessionActive(sessionId: string, auth: ResolvedGatewayAuth, tunnelOrigin?: string): boolean {
  return Boolean(getSqliteDatabase().prepare('SELECT 1 FROM browser_sessions WHERE session_id = ? AND auth_fingerprint = ? AND expires_at > ?')
    .get(sessionId, browserSessionFingerprint(auth, tunnelOrigin), Date.now()));
}

export function matchesTunnelBrowserSession(sessionId: string, token: string): boolean {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  return Boolean(getSqliteDatabase().prepare(`SELECT 1 FROM browser_sessions
    WHERE session_id = ? AND token_hash = ? AND auth_fingerprint LIKE 'tunnel:%' AND expires_at > ?`)
    .get(sessionId, digest(token), Date.now()));
}

export function revokeTunnelBrowserSessions(): string[] {
  return (getSqliteDatabase().prepare("DELETE FROM browser_sessions WHERE auth_fingerprint LIKE 'tunnel:%' RETURNING session_id").all() as Array<{ session_id: string }>)
    .map((row) => row.session_id);
}
export function deleteBrowserSession(sessionId: string): void {
  getSqliteDatabase().prepare('DELETE FROM browser_sessions WHERE session_id = ?').run(sessionId);
}
