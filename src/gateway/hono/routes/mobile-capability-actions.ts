import { randomUUID } from 'node:crypto';

import type { Context, Hono } from 'hono';
import { z } from 'zod';

import { builtinAgentReadOnlyError, isBuiltinStarterAgentId } from '../../../agent-catalog/id.js';
import { AgentCatalogRepository } from '../../../agent-catalog/repository.js';
import { AgentCatalogService } from '../../../agent-catalog/service.js';
import { McpConnectionDrafts, McpDraftError } from '../../../agent/mcp/connection-drafts.js';
import { searchSkillMarketplaces } from '../../../agent/skills/marketplace/search.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { getGatewayPrincipal, getAssistantOwnerId } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import { registerMobileCapabilityPanels } from './mobile-capability-panels.js';

const prefix = '/api/capabilities/mobile-actions';
const install = z.strictObject({
  selection: z.uuid(),
});
const agentProfile = z.strictObject({
  expectedRevision: z.number().int().positive(),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000),
});

/** The native surface accepts exact product operations from a paired owner device, never general Gateway administration. */
export function registerMobileCapabilityActions(app: Hono, deps: AuthenticatedRouteDeps): void {
  const { service, strictRateLimitMiddleware } = deps;
  const drafts = service.mcpDrafts ?? new McpConnectionDrafts({ readConfig: () => service.currentConfig,
    saveConfig: (next, expected) => service.saveConfig(next, expected) });
  const selections = new Map<string, { principal: string; name: string; title: string; description: string; version?: string; expiresAt: number }>();
  const guard = (fn: (c: Context) => unknown | Promise<unknown>) => async (c: Context) => {
    if (!getAssistantOwnerId(c)) return c.json({ ok: false, error: 'A paired owner device is required.' }, 403);
    c.header('Cache-Control', 'no-store');
    try { return c.json({ ok: true, payload: await fn(c) }); }
    catch (err) {
      const message = err instanceof McpDraftError ? err.message : err instanceof z.ZodError ? 'Invalid request.' : 'This operation could not be completed.';
      return c.json({ ok: false, error: message }, err instanceof McpDraftError ? err.status : 400);
    }
  };

  const searchSkills = async (c: Context, input: string, browse?: { category?: string; page: number; locale: 'zh-CN' | 'en' }) => {
    const query = z.string().trim().min(browse ? 0 : 2).max(160).parse(input);
    const result = await searchSkillMarketplaces({
      config: service.currentConfig, query, limit: browse ? 50 : 15, ...browse,
    });
    const installed = new Map(service.marketplace.getSkillsApi().catalog.map(skill => [skill.directoryId.toLowerCase(), skill.directoryId]));
    const now = Date.now(), principal = getGatewayPrincipal(c).principalId;
    for (const [key, value] of selections) if (value.expiresAt <= now) selections.delete(key);
    return { totalPages: result.totalPages, items: result.results.map(row => {
      const installedId = installed.get(row.id.toLowerCase()) ?? installed.get(row.install.reference.toLowerCase())
        ?? installed.get(row.install.reference.split('/').at(-1)?.toLowerCase() ?? '');
      const alreadyInstalled = Boolean(installedId);
      const selection = alreadyInstalled || row.security.status === 'fail' ? undefined : randomUUID();
      if (selection) {
        if (selections.size >= 1500) selections.delete(selections.keys().next().value!);
        selections.set(selection, {
          principal, name: row.install.reference, title: row.name, description: row.description,
          version: browse ? row.install.version : undefined, expiresAt: now + 10 * 60_000,
        });
      }
      return { id: row.install.reference, name: row.name, description: row.description, provider: 'store' as const,
        author: row.author, security: row.security.status, installed: alreadyInstalled, ...(browse ? { installedId } : {}),
        ...(row.category ? { category: row.category } : {}), selection, iconUrl: row.iconUrl };
    }),
    incomplete: result.sources.some(source => !source.ok) };
  };
  const readSelection = (c: Context, selection: string) => {
    const item = selections.get(selection);
    if (!item || item.expiresAt <= Date.now() || item.principal !== getGatewayPrincipal(c).principalId) {
      throw new McpDraftError(409, 'Search again before installing this skill.');
    }
    return item;
  };
  const installSkill = async (c: Context, selection: string) => {
    const item = readSelection(c, selection);
    selections.delete(selection);
    try {
      const result = await service.marketplace.installSkill({
        name: item.name, target: 'global', overwrite: false, ...(item.version ? { version: item.version } : {}),
      });
      return { installed: true, name: result.skillId };
    } catch (error) {
      selections.set(selection, item);
      throw error;
    }
  };
  app.get(prefix + '/skills', strictRateLimitMiddleware, guard(c => searchSkills(c, c.req.query('q') ?? '')));
  app.post(prefix + '/skills', strictRateLimitMiddleware, guard(async c => {
    const body = install.parse(await c.req.json());
    return installSkill(c, body.selection);
  }));
  registerMobileCapabilityPanels(app, deps, drafts, { search: searchSkills, install: installSkill, readSelection });

  function editableAgent(c: Context) {
    const id = c.req.param('id') ?? '';
    const agent = new AgentCatalogRepository().get(id);
    if (!agent || agent.enabled === false || agent.id === assistantAgentId(getAssistantOwnerId(c)!)) {
      throw new McpDraftError(404, 'This agent profile is not editable here.');
    }
    if (isBuiltinStarterAgentId(agent.id)) {
      throw new McpDraftError(403, builtinAgentReadOnlyError(agent.id));
    }
    return agent;
  }

  function publicAgentProfile(agent: ReturnType<typeof editableAgent>) {
    return { revision: agent.revision, name: agent.profile?.name ?? agent.id, description: agent.profile?.description ?? '' };
  }

  app.get(prefix + '/agent/:id', guard(c => publicAgentProfile(editableAgent(c))));
  app.post(prefix + '/agent/:id', strictRateLimitMiddleware, guard(async c => {
    const agent = editableAgent(c);
    const { expectedRevision, name, description } = agentProfile.parse(await c.req.json());
    if (agent.revision !== expectedRevision) throw new McpDraftError(409, 'The agent profile changed. Reopen it before saving.');
    const updated = await new AgentCatalogService().update(agent.id, {
      profile: { ...agent.profile, name, description },
    }, expectedRevision);
    service.refreshAgentCatalog();
    return publicAgentProfile(updated);
  }));
}
