import type { Hono } from 'hono';
import { z } from 'zod';

import { AgentStoreError, AgentStoreService } from '../../../agent-catalog/store-service.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const StoreAgentInstallBodySchema = z.object({
  packageName: z.string().trim().min(1).max(64),
  version: z.string().trim().min(1).max(64).optional(),
  agentId: z.string().trim().min(1).max(64).optional(),
  locale: z.string().trim().min(1).max(32).optional(),
  remix: z.boolean().optional(),
  includeRoutines: z.boolean().optional(),
}).strict();

const StoreAgentUpgradeBodySchema = z.object({
  version: z.string().trim().min(1).max(64).optional(),
  locale: z.string().trim().min(1).max(32).optional(),
}).strict();

function storeErrorResponse(c: { json: (body: unknown, status?: any) => Response }, error: unknown): Response {
  if (error instanceof AgentStoreError) {
    return c.json({ ok: false, error: { message: error.message, ...(error.code ? { code: error.code } : {}) } }, error.status);
  }
  const message = error instanceof Error ? error.message : String(error);
  return c.json({ ok: false, error: { message } }, 400);
}

function createAgentStoreService(deps: AuthenticatedRouteDeps): AgentStoreService {
  return new AgentStoreService({
    getConfig: () => deps.service.currentConfig,
    automationService: deps.service.automationServiceInstance,
    hasLocalAppPackage: (packageName) => {
      try {
        return deps.service.localApps.list().some((app) => app.storePackageName === packageName);
      } catch {
        return false;
      }
    },
    onCatalogChanged: () => {
      deps.service.refreshAgentCatalog();
    },
  });
}

export function registerAgentStoreRoutes(authenticated: Hono, deps: AuthenticatedRouteDeps): void {
  const storeService = createAgentStoreService(deps);

  authenticated.get('/api/agents/store', async (c) => {
    try {
      const pageRaw = c.req.query('page');
      const pageSizeRaw = c.req.query('pageSize');
      const sortRaw = c.req.query('sort');
      const locale = c.req.query('locale') || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const catalog = await storeService.listStoreAgents({
        q: c.req.query('q'),
        category: c.req.query('category'),
        sort: sortRaw === 'newest' ? 'newest' : (sortRaw === 'downloads' ? 'downloads' : undefined),
        page: pageRaw ? Number(pageRaw) : undefined,
        pageSize: pageSizeRaw ? Number(pageSizeRaw) : undefined,
        locale,
      });
      return c.json({ ok: true, payload: catalog });
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  authenticated.get('/api/agents/store/:name', async (c) => {
    try {
      const detail = await storeService.getStoreAgentDetail(c.req.param('name'));
      if (!detail) {
        return c.json({ ok: false, error: { message: 'Store agent not found' } }, 404);
      }
      return c.json({ ok: true, payload: detail });
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  authenticated.post('/api/agents/store/install', deps.strictRateLimitMiddleware, async (c) => {
    try {
      const raw = await c.req.json().catch(() => null);
      const parsed = StoreAgentInstallBodySchema.safeParse(raw);
      if (!parsed.success) {
        return c.json(
          { ok: false, error: { message: parsed.error.issues[0]?.message ?? 'Invalid store agent install request' } },
          400,
        );
      }
      const principal = getGatewayPrincipal(c);
      const isAdmin = hasGatewayScope(principal.scopes, 'gateway.admin');
      const locale = parsed.data.locale || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const result = await storeService.installFromStore({
        packageName: parsed.data.packageName,
        version: parsed.data.version,
        agentId: parsed.data.agentId,
        locale,
        remix: parsed.data.remix,
        includeRoutines: parsed.data.includeRoutines,
        verifiedOnly: !isAdmin,
      });
      return c.json({ ok: true, payload: result }, result.alreadyInstalled ? 200 : 201);
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  authenticated.post('/api/agents/:id/upgrade', deps.strictRateLimitMiddleware, async (c) => {
    try {
      const raw = await c.req.json().catch(() => ({}));
      const parsed = StoreAgentUpgradeBodySchema.safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json(
          { ok: false, error: { message: parsed.error.issues[0]?.message ?? 'Invalid store agent upgrade request' } },
          400,
        );
      }
      const principal = getGatewayPrincipal(c);
      const isAdmin = hasGatewayScope(principal.scopes, 'gateway.admin');
      const locale = parsed.data.locale || c.req.header('Accept-Language')?.split(',')[0]?.trim();
      const updated = await storeService.upgradeFromStore(c.req.param('id'), {
        version: parsed.data.version,
        locale,
        verifiedOnly: !isAdmin,
      });
      return c.json({ ok: true, payload: { agent: updated } });
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });

  authenticated.delete('/api/agents/:id/store', deps.strictRateLimitMiddleware, async (c) => {
    try {
      const deleteRoutinesRaw = c.req.query('deleteRoutines');
      const deleteRoutines = deleteRoutinesRaw !== '0' && deleteRoutinesRaw !== 'false';
      const result = await storeService.removeStoreAgent(c.req.param('id'), {
        deleteRoutines,
        purge: true,
      });
      return c.json({ ok: true, payload: result });
    } catch (error) {
      return storeErrorResponse(c, error);
    }
  });
}
