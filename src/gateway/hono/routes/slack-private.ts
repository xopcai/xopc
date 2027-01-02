import { readFile } from 'node:fs/promises';

import { getConnInfo } from '@hono/node-server/conninfo';
import type { Context, Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { browserLink } from '../../../auth/oauth/connect.js';
import { connectClient, connectEnabled } from '../../../connectors/managed-slack.js';
import { renderSlackPrivateView } from '../../../connectors/slack-private-view.js';
import { HostedShareBindingStore } from '../../../share/hosted-session-share.js';
import { authenticateBrowserSession } from '../../../storage/sqlite/browser-session-repository.js';
import { getSessionMetadata } from '../../../storage/sqlite/session-read-repository.js';
import { readBrowserSessionCookie } from '../../security/browser-session.js';
import { isCloudCellMode } from '../../security/cloud-edge-assertion.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { isLoopbackClientIp } from '../../security/loopback.js';
import { isRemoteIngress } from '../../security/tunnel-ingress.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const base = '/api/connectors/managed/slack-private';
const uuid = z.string().uuid();
const identity = z.object({ teamId: z.string(), userId: z.string(), label: z.string() });
const account = z.object({
  connectorId: z.literal('slack'), backend: z.literal('xopc_connect'), connectionId: uuid,
  account: identity, status: z.string(), epoch: z.number().int().positive(),
  capabilities: z.object({ 'messages.search.public': z.object({ state: z.string(), reason: z.string().optional() }) }),
});
const attempt = z.object({ attemptId: uuid, status: z.string(), account: identity.optional(),
  authorizationUrl: z.string().optional(), connectionId: uuid.optional() });
const binding = z.object({ conversationId: uuid, connectionId: uuid, epoch: z.number().int().positive() });
const action = z.enum(['authorize', 'confirm', 'render']);
const proof = binding.extend({ action, nonce: uuid });
const input = z.discriminatedUnion('action', [
  z.object({ conversationId: uuid, action: z.literal('accounts') }).strict(),
  binding.extend({ action: z.literal('check'), attemptId: uuid }).strict(),
  proof.extend({ action: z.literal('authorize') }).strict(),
  proof.extend({ action: z.literal('confirm'), attemptId: uuid }).strict(),
  proof.extend({ action: z.literal('render'), query: z.string().trim().min(1).max(500) }).strict(),
]);
const safeCodes = new Set(['scope_required', 'distribution_restricted', 'policy_denied', 'invalid_access_token',
  'rate_limited', 'connection_not_found', 'reauth_required', 'revision_changed', 'attempt_expired', 'timeout', 'cancelled']);

export function registerSlackPrivateRoutes(app: Hono, { service, strictRateLimitMiddleware }: AuthenticatedRouteDeps) {
  // One outstanding user gesture per pinned local browser. Never retain the query or response.
  let pending: { key: string; until: number } | undefined;
  let authorizing: { session: string; account: string; epoch: number; grant: string; id: string } | undefined;
  const shares = new HostedShareBindingStore();
  async function context(c: Context, conversationId: string) {
    const env = process.env;
    const principal = getGatewayPrincipal(c);
    const url = new URL(c.req.url);
    if (env.XOPC_SLACK_PRIVATE_ENABLED !== '1' || !env.XOPC_SLACK_PRIVATE_CA_FILE ||
        !env.XOPC_SLACK_PRIVATE_CERT_FILE || !env.XOPC_SLACK_PRIVATE_KEY_FILE ||
        !connectEnabled(service.currentConfig) || env.XOPC_SLACK_PRIVATE_CONVERSATION !== conversationId ||
        !principal.browserSessionId || principal.browserSessionId !== env.XOPC_SLACK_PRIVATE_BROWSER ||
        principal.kind !== 'owner' || isRemoteIngress(c) || isCloudCellMode() ||
        !isLoopbackClientIp(getConnInfo(c).remote.address) || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        c.req.header('origin') !== url.origin || c.req.header('sec-fetch-site') !== 'same-origin' ||
        c.req.header('forwarded') || c.req.header('x-forwarded-for') || c.req.header('authorization')) return;
    const cookie = readBrowserSessionCookie(c);
    if (!cookie || authenticateBrowserSession(cookie, service.getResolvedAuth())?.sessionId !== principal.browserSessionId) return;
    const meta = getSessionMetadata(conversationId);
    if (!meta?.transcriptId || meta.sessionType !== 'chat' || meta.sourceChannel !== 'webchat' ||
        meta.status !== 'active' || meta.projectId || meta.parentConversationId || meta.activeSchedule ||
        meta.routing?.peerKind !== 'direct' || meta.routing.source !== 'webchat') return;
    if ((await shares.list(meta.transcriptId)).some(share => !share.revoked)) return;
    return [principal.browserSessionId, meta.transcriptId, conversationId].join('/');
  }
  const key = (session: string, data: z.infer<typeof proof>) =>
    [session, data.connectionId, data.epoch, data.action, data.nonce].join('/');
  app.use(base + '/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
  }, bodyLimit({ maxSize: 8192 }));
  app.post(base + '/available', async c => {
    const id = c.req.header('X-XOPC-Conversation');
    return c.json({ enabled: !!id && uuid.safeParse(id).success && !!(await context(c, id)) });
  });
  app.post(base + '/gesture', strictRateLimitMiddleware, async c => {
    if (c.req.header('sec-fetch-user') !== '?1' || c.req.header('sec-fetch-mode') !== 'navigate' ||
        c.req.header('sec-fetch-dest') !== 'iframe' || c.req.header('content-type') !== 'application/x-www-form-urlencoded') {
      return c.body(null, 403);
    }
    const parsed = proof.extend({ epoch: z.coerce.number().int().positive() }).strict()
      .safeParse(Object.fromEntries(new URLSearchParams(await c.req.text())));
    if (!parsed.success) return c.body(null, 400);
    const session = await context(c, parsed.data.conversationId);
    if (!session) return c.body(null, 403);
    pending = { key: key(session, parsed.data), until: Date.now() + 5000 };
    return c.text('OK');
  });
  app.post(base + '/request', strictRateLimitMiddleware, async c => {
    const parsed = input.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'invalid_input' }, 400);
    const data = parsed.data;
    const session = await context(c, data.conversationId);
    if (!session || c.req.header('sec-fetch-dest') !== 'empty') return c.json({ error: 'policy_denied' }, 403);
    if ('nonce' in data) {
      if (!pending || pending.until <= Date.now() || pending.key !== key(session, data)) return c.json({ error: 'gesture_required' }, 403);
      pending = undefined;
    }
    try {
      const config = service.currentConfig;
      const client = await connectClient(config, c.req.raw.signal);
      if (!client.state.grant) return c.json({ error: 'reauth_required' }, 409);
      const accounts = async (source = client) => {
        const result = await source.request('/connections', z.object({ items: z.array(z.unknown()) }));
        return result.items.flatMap(item => {
          const row = account.safeParse(item);
          if (!row.success || row.data.status !== 'active') return [];
          const cap = row.data.capabilities['messages.search.public'];
          return [{ ...row.data.account, connectionId: row.data.connectionId, epoch: row.data.epoch,
            access: cap.reason === 'private_view_required' ? 'ready' : cap.state === 'needs_scope' ? 'scope' : 'restricted' }];
        });
      };
      const list = await accounts();
      if (data.action === 'accounts') return c.json({ accounts: list });
      const selected = list.find(row => row.connectionId === data.connectionId && row.epoch === data.epoch);
      if (!selected || await context(c, data.conversationId) !== session) throw new Error('revision_changed');
      if (selected.access === 'restricted') throw new Error('distribution_restricted');
      if (data.action === 'authorize') {
        if (selected.access !== 'scope') throw new Error('policy_denied');
        const result = await client.request('/authorizations', attempt, {
          connectorId: 'slack', capabilities: ['channels.list', 'messages.search.public'], connectionId: selected.connectionId,
        }, data.nonce);
        authorizing = { session, account: selected.connectionId, epoch: selected.epoch, grant: client.state.grant, id: result.attemptId };
        return c.json({ attemptId: result.attemptId, url: browserLink(result.authorizationUrl!, client.oauth.endpoint.issuer,
          '/api/v1/connectors/slack/start') });
      }
      if (data.action === 'check' || data.action === 'confirm') {
        if (!authorizing || authorizing.session !== session || authorizing.account !== selected.connectionId ||
            authorizing.epoch !== selected.epoch || authorizing.id !== data.attemptId || authorizing.grant !== client.state.grant) {
          throw new Error('attempt_expired');
        }
        const path = '/authorizations/' + data.attemptId;
        const current = await client.request(path, attempt);
        if (current.attemptId !== data.attemptId) throw new Error('policy_denied');
        if (['pending', 'exchanging'].includes(current.status)) return c.json({ status: 'pending' });
        if (current.status !== 'awaiting_confirmation' || current.account?.teamId !== selected.teamId ||
            current.account?.userId !== selected.userId) throw new Error('reauth_required');
        if (data.action === 'check') return c.json({ status: 'confirm' });
        if (await context(c, data.conversationId) !== session) throw new Error('policy_denied');
        authorizing = undefined;
        const result = await client.request(path + '/confirm', attempt, { teamId: selected.teamId, userId: selected.userId });
        if (result.status !== 'succeeded' || result.connectionId !== selected.connectionId) throw new Error('revision_changed');
        return c.json({ accounts: await accounts() });
      }
      if (selected.access !== 'ready') throw new Error('scope_required');
      const token = await client.oauth.token();
      if (!token || token.grant !== client.state.grant) throw new Error('reauth_required');
      const [ca, cert, keyFile] = await Promise.all(['CA', 'CERT', 'KEY'].map(name =>
        readFile(process.env['XOPC_SLACK_PRIVATE_' + name + '_FILE']!)));
      const page = await renderSlackPrivateView({ ca, cert, key: keyFile, port: 3056,
        accessToken: token.access_token, signal: c.req.raw.signal }, selected.connectionId, data.query, selected.epoch);
      const fresh = await connectClient(service.currentConfig, c.req.raw.signal);
      if (fresh.state.grant !== client.state.grant ||
          fresh.state.backendId !== client.state.backendId || !(await accounts(fresh)).some(row =>
            row.connectionId === selected.connectionId && row.epoch === selected.epoch && row.access === 'ready') || await context(c, data.conversationId) !== session) {
        throw new Error('revision_changed');
      }
      return c.json(page);
    } catch (err) {
      const code = err instanceof Error && safeCodes.has(err.message) ? err.message : 'private_view_unavailable';
      return c.json({ error: code }, 409);
    }
  });
}
