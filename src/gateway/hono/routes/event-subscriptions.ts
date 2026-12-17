import type { Context, Hono } from 'hono';

import { subscriptionsChanged } from '../../../event-center/changes.js';
import { listReplies, replyAction } from '../../../event-center/githubReplies.js';
import { choose, ownerView } from '../../../event-center/discovery.js';
import { availableSources, eventCenterEnabled } from '../../../event-center/registry.js';
import { proposeMigration, rollbackMigration } from '../../../event-center/migration.js';
import { change, changeChecked, history, proposeChecked, view } from '../../../event-center/subscriptions.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

function guard(c: Context) {
  c.header('Cache-Control', 'no-store');
  if (!eventCenterEnabled()) return c.json({ error: 'Disabled' }, 404);
  if (getGatewayPrincipal(c).kind !== 'owner') return c.json({ error: 'Owner required' }, 403);
}

export function registerEventSubscriptionRoutes(app: Hono, deps: AuthenticatedRouteDeps) {
  const path = '/api/sessions/:key/event-subscriptions';
  app.get('/api/event-sources', (c) => guard(c) ?? c.json({ sources: availableSources() }));
  const handle = async (c: Context) => {
    const denied = guard(c);
    if (denied) return denied;
    const key = c.req.param('key');
    if (!key) return c.json({ error: 'Conversation required' }, 400);
    const id = c.req.param('id');
    const config = () => deps.service.currentConfig;
    const details = () => ({ ...ownerView(key, config()), replies: listReplies(key, config) });
    try {
      if (c.req.method === 'GET') {
        if (!id) return c.json(c.req.query('history') === '1' ? { history: history(key) } : details());
        const sub = view(key).subscriptions.find((s) => s.id === id);
        if (!sub) return c.json({ error: 'Not found' }, 404);
        return c.json(c.req.path.endsWith('/history') ? { history: history(key, id) } : sub);
      }
      if (c.req.method === 'DELETE') {
        const version = c.req.header('If-Match')?.replace(/^"|"$/g, '');
        change(key, { id, action: 'cancel', revision: Number(version) });
      } else {
        const body = await c.req.json();
        if (id) {
          if (!['pause', 'resume', 'activate', 'remove'].includes(body.action))
            return c.json({ error: 'Invalid action' }, 400);
          await changeChecked(key, { ...body, id });
        } else if (c.req.path.endsWith('/preview')) return c.json(await proposeChecked(key, body, true));
        else if (c.req.path.endsWith('/cancel')) change(key, { action: 'cancelMany', targets: body.targets });
        else if (body.action === 'preview' || body.action === 'propose')
          return c.json(await proposeChecked(key, body.spec, body.action === 'preview'));
        else if (body.action === 'migrate') await proposeMigration(key, body);
        else if (body.action === 'rollbackMigration') rollbackMigration(key, body);
        else if (body.action === 'choose') choose(deps.service.currentConfig, key, body);
        else if (typeof body.action === 'string' && body.action.endsWith('Reply')) {
          try {
            await replyAction(key, body, config);
          } finally {
            subscriptionsChanged(key);
          }
        } else await changeChecked(key, body);
      }
      return c.json(details());
    } catch (error) {
      if (error instanceof Error && /^Missing verified read capability: [A-Z0-9_]+$/.test(error.message)) {
        return c.json({ error: error.message, code: 'missing_read_capability' }, 409);
      }
      return c.json({ error: 'Invalid or stale subscription. Refresh and retry.' }, 409);
    }
  };
  app.on(['GET', 'POST'], path, handle);
  app.post(path + '/preview', handle);
  app.post(path + '/cancel', handle);
  app.on(['GET', 'PATCH', 'DELETE'], path + '/:id', handle);
  app.get(path + '/:id/history', handle);
}
