import type { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { authenticateBrowserSession, BrowserSessionLimitError, createBrowserSession, deleteBrowserSession } from '../../../storage/sqlite/browser-session-repository.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { browserCookieRequestAllowed, clearBrowserSessionCookie, readBrowserSessionCookie, writeBrowserSessionCookie } from '../../security/browser-session.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { getOrCreateGatewayIdentity } from '../../../storage/sqlite/gateway-identity-repository.js';
import type { GatewayService } from '../../service.js';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import { isRemoteIngress, isTunnelIngress } from '../../security/tunnel-ingress.js';
import { consumeTunnelBrowserInvitation, getTunnelBrowserOrigin, TUNNEL_BROWSER_PREFIX } from '../../security/tunnel-browser.js';
import { publicDeviceRateLimit } from '../middleware/public-device-rate-limit.js';
import { logTunnelAudit } from '../../../tunnel/tunnel-audit.js';

// Replay changes between the initial HTTP snapshots and the first WebSocket handshake.
function realtimeCursors(service: GatewayService) {
  const broker = service.realtime?.broker;
  if (!broker) return undefined;
  return {
    gateway: broker.currentSequence('gateway'),
    sessions: broker.currentSequence('sessions'),
    'resources:automations': broker.currentSequence('resources:automations'),
  };
}

export function disconnectBrowser(service: GatewayService, principalId: string): void {
  service.realtime.disconnectPrincipal(principalId);
  service.voiceRealtime.disconnectPrincipal(principalId);
  service.noteRecordingLiveStreams.disconnectPrincipal(principalId);
  service.tuiTerminalWs?.disconnectPrincipal(principalId);
}

export function registerPublicTunnelBrowserExchange(app: Hono, service: GatewayService): void {
  app.post('/api/browser-session/tunnel', publicDeviceRateLimit('browser-enrollment'), bodyLimit({ maxSize: 512 }), async (c) => {
    if (!isTunnelIngress(c)) return c.notFound();
    c.header('Cache-Control', 'no-store');
    if (!browserCookieRequestAllowed(c)) return c.json({ error: 'Forbidden', code: 'csrf_rejected' }, 403);
    const body: unknown = await c.req.json().catch(() => null);
    const code = body && typeof body === 'object' && 'code' in body ? body.code : undefined;
    const origin = getTunnelBrowserOrigin();
    const auth = service.getResolvedAuth();
    if (typeof code !== 'string' || !origin || !consumeTunnelBrowserInvitation(code, auth, origin)) {
      return c.json({ error: 'Invalid or expired pairing code', code: 'invalid_browser_pairing_code' }, 401);
    }
    try {
      const previous = readBrowserSessionCookie(c);
      const previousId = previous ? authenticateBrowserSession(previous, auth, origin)?.sessionId : undefined;
      const session = createBrowserSession(auth, previousId, origin);
      if (previousId) disconnectBrowser(service, `${TUNNEL_BROWSER_PREFIX}${previousId}`);
      writeBrowserSessionCookie(c, session.token, session.expiresAt);
      logTunnelAudit('tunnel.browser.signed_in', { sessionId: session.sessionId }, 'Remote browser signed in');
      return c.json({ conversationId: `${getOrCreateGatewayIdentity().id}:${TUNNEL_BROWSER_PREFIX}${session.sessionId}`, realtimeCursors: realtimeCursors(service), tunnel: true });
    } catch (error) {
      if (error instanceof BrowserSessionLimitError) return c.json({ error: 'Browser session limit reached' }, 409);
      throw error;
    }
  });
}

export function registerBrowserSessionRoutes(app: Hono, deps: AuthenticatedRouteDeps): void {
  app.get('/api/browser-session', (c) => {
    c.header('Cache-Control', 'no-store');
    const principal = getGatewayPrincipal(c);
    return c.json({
      conversationId: `${getOrCreateGatewayIdentity().id}:${principal.principalId}`,
      realtimeCursors: realtimeCursors(deps.service),
      ...(isTunnelIngress(c) && principal.browserSessionId ? { tunnel: true } : {}),
      ...(isCloudCellMode() ? { cloud: true } : {}),
    });
  });
  app.post('/api/browser-session', deps.strictRateLimitMiddleware, (c) => {
    if (isRemoteIngress(c) || isCloudCellMode()) return c.notFound();
    const principal = getGatewayPrincipal(c);
    if (principal.kind !== 'owner' || !browserCookieRequestAllowed(c)) return c.json({ error: 'Forbidden' }, 403);
    let session;
    try { session = createBrowserSession(deps.service.getResolvedAuth(), principal.browserSessionId); }
    catch (error) {
      if (error instanceof BrowserSessionLimitError) return c.json({ error: 'Browser session limit reached' }, 409);
      throw error;
    }
    if (principal.browserSessionId) {
      disconnectBrowser(deps.service, principal.principalId);
    }
    writeBrowserSessionCookie(c, session.token, session.expiresAt);
    c.header('Cache-Control', 'no-store');
    return c.json({ conversationId: `${getOrCreateGatewayIdentity().id}:browser:${session.sessionId}`, realtimeCursors: realtimeCursors(deps.service) });
  });
  app.delete('/api/browser-session', (c) => {
    if (!browserCookieRequestAllowed(c)) return c.json({ error: 'Forbidden' }, 403);
    const principal = getGatewayPrincipal(c);
    if (principal.browserSessionId) {
      deleteBrowserSession(principal.browserSessionId);
      disconnectBrowser(deps.service, principal.principalId);
    }
    clearBrowserSessionCookie(c);
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true });
  });
}
