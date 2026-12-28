import { StoreAppInstallRequestSchema, StoreAppUpgradeRequestSchema } from '@xopcai/gateway-contract';
import type { Hono } from 'hono';

import { capabilityHttpError } from '../../../capabilities/adapters/http.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';

import type { AuthenticatedRouteDeps } from './deps.js';

export function registerLocalAppStoreRoutes(app: Hono, deps: AuthenticatedRouteDeps): void {
  app.get('/api/local-apps/store', async (c) => {
    try {
      const pageRaw = c.req.query('page');
      const pageSizeRaw = c.req.query('pageSize');
      const sortRaw = c.req.query('sort');
      const catalog = await deps.service.localApps.listStoreApps({
        q: c.req.query('q'),
        category: c.req.query('category'),
        sort: sortRaw === 'newest' ? 'newest' : (sortRaw === 'downloads' ? 'downloads' : undefined),
        page: pageRaw ? Number(pageRaw) : undefined,
        pageSize: pageSizeRaw ? Number(pageSizeRaw) : undefined,
      });
      return c.json(catalog);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/store/install', async (c) => {
    try {
      const raw = await c.req.json().catch(() => null);
      const parsed = StoreAppInstallRequestSchema.safeParse(raw);
      if (!parsed.success) {
        return c.json({ error: 'Invalid store app install request', issues: parsed.error.issues }, 400);
      }
      const principal = getGatewayPrincipal(c);
      const isAdmin = hasGatewayScope(principal.scopes, 'gateway.admin');
      const result = await deps.service.localApps.installFromStore({
        packageName: parsed.data.packageName,
        version: parsed.data.version,
        remix: parsed.data.remix,
        verifiedOnly: !isAdmin,
      });
      deps.service.markCloudStateDirty?.('local_app_store_install');
      if (isAdmin) {
        return c.json(result, result.alreadyInstalled ? 200 : 201);
      }
      const { draftPreviewUrl: _draftPreviewUrl, ...nonAdminApp } = result.app;
      return c.json({ app: nonAdminApp, alreadyInstalled: result.alreadyInstalled }, result.alreadyInstalled ? 200 : 201);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/store/:name', async (c) => {
    try {
      const detail = await deps.service.localApps.getStoreAppDetail(c.req.param('name'));
      if (!detail) return c.json({ error: 'Store app not found' }, 404);
      return c.json({ app: detail });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:id/upgrade', async (c) => {
    try {
      const raw = await c.req.json().catch(() => ({}));
      const parsed = StoreAppUpgradeRequestSchema.safeParse(raw ?? {});
      if (!parsed.success) {
        return c.json({ error: 'Invalid store app upgrade request', issues: parsed.error.issues }, 400);
      }
      const principal = getGatewayPrincipal(c);
      const isAdmin = hasGatewayScope(principal.scopes, 'gateway.admin');
      const updated = await deps.service.localApps.upgradeFromStore(c.req.param('id'), {
        version: parsed.data.version,
        verifiedOnly: !isAdmin,
      });
      deps.service.markCloudStateDirty?.('local_app_store_upgrade');
      if (isAdmin) {
        return c.json({ app: updated });
      }
      const { draftPreviewUrl: _draftPreviewUrl, ...nonAdminApp } = updated;
      return c.json({ app: nonAdminApp });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:id/store', async (c) => {
    try {
      const deleteRecords = c.req.query('deleteRecords') === '1' || c.req.query('deleteRecords') === 'true';
      const result = await deps.service.localApps.removeStoreApp(c.req.param('id'), { deleteRecords });
      deps.service.markCloudStateDirty?.('local_app_store_remove');
      return c.json(result);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });
}
