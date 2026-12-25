import type { Context, Hono } from 'hono';

import { McpDraftError, type McpConnectionDrafts } from '../../../agent/mcp/connection-drafts.js';
import { getAssistantOwnerId } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { createAgentsPanelHandler } from './mobile-capability-panels/agents-panel.js';
import { createChannelsPanelHandler } from './mobile-capability-panels/channels-panel.js';
import { createConnectionsPanelHandler } from './mobile-capability-panels/connections-panel.js';
import { createPluginsPanelHandler } from './mobile-capability-panels/plugins-panel.js';
import { createSkillsPanelHandler } from './mobile-capability-panels/skills-panel.js';
import {
  schema,
  stableId,
  type Command,
  type Field,
  type Panel,
  type PanelAction,
  type PanelCopyable,
  type PanelLink,
  type SkillMarket,
  type Translator,
} from './mobile-capability-panels/types.js';

export type { Command, Field, Panel, PanelAction, PanelCopyable, PanelLink, Translator };

const path = '/api/capabilities/mobile-actions/panel/:category';

export function registerMobileCapabilityPanels(
  app: Hono,
  { service, strictRateLimitMiddleware }: AuthenticatedRouteDeps,
  drafts: McpConnectionDrafts,
  skillMarket: SkillMarket,
): void {
  const skill = createSkillsPanelHandler(service, skillMarket);
  const agent = createAgentsPanelHandler(service);
  const connection = createConnectionsPanelHandler(service, drafts);
  const plugin = createPluginsPanelHandler(service);
  const channel = createChannelsPanelHandler(service);

  const handle = (write: boolean) => async (c: Context) => {
    const owner = getAssistantOwnerId(c);
    if (!owner) return c.json({ ok: false, error: 'A paired owner device is required.' }, 403);
    c.header('Cache-Control', 'no-store');
    const zh = (c.req.query('locale') ?? '').toLowerCase().startsWith('zh');
    const t: Translator = (cn, en) => (zh ? cn : en);
    try {
      const id = stableId.parse(c.req.query('id'));
      const command = write ? schema.parse(await c.req.json()) : undefined;
      const category = c.req.param('category');
      let payload: Panel;
      switch (category) {
        case 'skills':
          payload = await skill(c, id, t, command);
          break;
        case 'agents':
          payload = await agent(id, owner, t, command);
          break;
        case 'connections':
          payload = await connection(c, id, t, command);
          break;
        case 'plugins':
          payload = await plugin(c, id, t, command);
          break;
        case 'channels':
          payload = await channel(c, id, t, command);
          break;
        default:
          return c.json({ ok: false, error: 'Unknown capability category.' }, 404);
      }
      return c.json({ ok: true, payload });
    } catch (error) {
      return c.json(
        {
          ok: false,
          error: error instanceof McpDraftError
            ? error.message
            : t('配置未完成，请检查已填写的信息。', 'Could not complete setup. Check the supplied information.'),
        },
        error instanceof McpDraftError ? error.status : 400,
      );
    }
  };

  app.get(path, handle(false));
  app.post(path, strictRateLimitMiddleware, handle(true));
}
