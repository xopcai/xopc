import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import type { ResolvedGatewayAuth } from '../auth.js';
import { browserSessionFingerprint, matchesTunnelBrowserSession } from '../../storage/sqlite/browser-session-repository.js';
import { loadTunnelState } from '../../tunnel/tunnel-state.js';
import { type GatewayScope } from './gateway-scopes.js';
import { safeEqualSecret } from './secret-equal.js';
import { isTunnelUpgrade } from './tunnel-ingress.js';

export const TUNNEL_BROWSER_COOKIE = '__Host-xopc-tunnel-session';
export const TUNNEL_BROWSER_PREFIX = 'tunnel-browser:';
export const TUNNEL_BROWSER_SCOPES = [
  'gateway.status', 'agents.read', 'agents.run', 'sessions.read', 'sessions.write',
  'workspace.read', 'workspace.write', 'tasks.read', 'tasks.write', 'automations.read',
] as const satisfies readonly GatewayScope[];

const codeDigest = (code: string) => createHash('sha256').update(code).digest('hex');
let invitation: { digest: string; fingerprint: string; expiresAt: number } | undefined;

export function getTunnelBrowserOrigin(): string | undefined {
  try {
    const url = new URL(loadTunnelState()?.publicUrl ?? '');
    if (url.protocol === 'https:' && !url.username && !url.password) return url.origin;
  } catch { /* No registered public origin. */ }
}

export function issueTunnelBrowserInvitation(auth: ResolvedGatewayAuth, origin: string) {
  const fingerprint = browserSessionFingerprint(auth, origin);
  if (!fingerprint) throw new Error('Gateway credentials are unavailable');
  const code = `xopc_web_${randomBytes(32).toString('base64url')}`;
  const expiresAt = Date.now() + 5 * 60_000;
  invitation = { digest: codeDigest(code), fingerprint, expiresAt };
  return { code, expiresAt };
}

export function consumeTunnelBrowserInvitation(code: string, auth: ResolvedGatewayAuth, origin: string): boolean {
  if (!invitation || invitation.expiresAt <= Date.now()
    || invitation.fingerprint !== browserSessionFingerprint(auth, origin)
    || !/^xopc_web_[A-Za-z0-9_-]{43}$/.test(code) || !safeEqualSecret(codeDigest(code), invitation.digest)) return false;
  invitation = undefined;
  return true;
}

export function clearTunnelBrowserInvitation(): void { invitation = undefined; }

export function verifyTunnelBrowserUpgrade(request: IncomingMessage, principalId: string): boolean {
  if (!isTunnelUpgrade(request) || !principalId.startsWith(TUNNEL_BROWSER_PREFIX)) return false;
  const origin = getTunnelBrowserOrigin();
  if (!origin || request.headers.origin !== origin || request.headers.host !== new URL(origin).host) return false;
  const cookies = request.headers.cookie?.split(';').map((entry) => entry.trim()) ?? [];
  const matches = cookies.filter((entry) => entry.startsWith(`${TUNNEL_BROWSER_COOKIE}=`));
  return matches.length === 1 && matchesTunnelBrowserSession(
    principalId.slice(TUNNEL_BROWSER_PREFIX.length), matches[0].slice(TUNNEL_BROWSER_COOKIE.length + 1),
  );
}
