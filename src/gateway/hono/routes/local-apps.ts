import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { relative, resolve } from 'node:path';

import type { Context, Hono } from 'hono';
import {
  LocalAppSourceHashSchema,
  StoreAppInstallRequestSchema,
  StoreAppUpgradeRequestSchema,
} from '@xopcai/gateway-contract';
import { capabilityHttpContext, capabilityHttpError } from '../../../capabilities/adapters/http.js';

import { extensionAssetMimeType } from '../lib/extension-assets.js';
import { getGatewayPrincipal } from '../../security/gateway-principal.js';
import { hasGatewayScope } from '../../security/gateway-scopes.js';
import type { AuthenticatedRouteDeps } from './deps.js';
import type { GatewayService } from '../../service.js';
import {
  injectLocalAppRuntimeBridge,
  LOCAL_APP_RUNTIME_BRIDGE_HASH,
} from '../../../local-apps/preview-runtime-bridge.js';
import { readLocalAppAcceptanceConfig } from '../../../local-apps/acceptance.js';
import { CapabilityError, type CapabilityDispatcher } from '../../../capabilities/runtime/dispatcher.js';
import { parseLocalAppFixGuidanceInput } from '../../../local-apps/fix-guidance.js';
import type { LocalAppPreviewTarget } from '../../../local-apps/types.js';

const LOCAL_APP_PREVIEW_CSP =
  "default-src 'self'; " +
  `script-src 'self' 'sha256-${LOCAL_APP_RUNTIME_BRIDGE_HASH}'; ` +
  "style-src 'self' 'unsafe-inline'; " +
  "img-src 'self' data: blob:; " +
  "connect-src 'none'; " +
  "frame-ancestors 'self'; " +
  "frame-src 'none'; " +
  "base-uri 'none'; " +
  "object-src 'none'; " +
  "form-action 'none'";

function servePreviewAsset(
  c: Context,
  preview: LocalAppPreviewTarget,
  prefix: string,
  cacheControl: string,
): Response {
  const origin = c.req.header('origin');
  const cors = { 'Access-Control-Allow-Origin': origin === 'null' ? 'null' : origin || '*' } as const;
  let assetPath = c.req.path.startsWith(prefix) ? c.req.path.slice(prefix.length) : '';
  try {
    assetPath = decodeURIComponent(assetPath);
  } catch {
    return c.json({ error: 'Invalid asset path' }, 400, cors);
  }
  if (!assetPath || assetPath.includes('..')) return c.json({ error: 'Invalid asset path' }, 400, cors);
  if (!existsSync(preview.uiRoot)) return c.json({ error: 'Not found' }, 404, cors);
  const root = realpathSync(resolve(preview.uiRoot));
  const unresolvedPath = resolve(root, assetPath);
  const fullPath = existsSync(unresolvedPath) ? realpathSync(unresolvedPath) : unresolvedPath;
  const rel = relative(root, fullPath);
  if (rel.startsWith('..') || rel === '') return c.json({ error: 'Path traversal denied' }, 403, cors);
  if (!assetPath.startsWith('ui/') || assetPath.split('/').some(part => part.startsWith('.'))
    || /\.(?:map|txt|env)$/i.test(assetPath)) return c.json({ error: 'Not found' }, 404, cors);
  if (!existsSync(fullPath) || !statSync(fullPath).isFile()) return c.json({ error: 'Not found' }, 404, cors);
  const mimeType = extensionAssetMimeType(assetPath);
  const content = readFileSync(fullPath);
  let textContent: string | null = null;
  if (mimeType.startsWith('text/html')) {
    let acceptance;
    try {
      acceptance = readLocalAppAcceptanceConfig(preview.uiRoot);
    } catch {
      acceptance = { schemaVersion: 1 as const, scenarios: [] };
    }
    textContent = injectLocalAppRuntimeBridge(content.toString('utf8'), acceptance);
  } else if (mimeType.startsWith('text/')) {
    textContent = content.toString('utf8');
  }
  return new Response(textContent ?? new Uint8Array(content), {
    headers: {
      'Content-Type': mimeType,
      'Content-Security-Policy': LOCAL_APP_PREVIEW_CSP,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      ...cors,
    },
  });
}

export function registerPublicLocalAppPreviewRoutes(app: Hono, service: GatewayService): void {
  app.get('/api/local-apps/preview/:token/draft/*', (c) => {
    const preview = service.localApps.resolveDraftPreview(c.req.param('token'));
    if (!preview) return c.json({ error: 'Preview not found' }, 404);
    return servePreviewAsset(c, preview, `/api/local-apps/preview/${preview.previewToken}/draft/`, 'no-store');
  });

  app.get('/api/local-apps/preview/:token/snapshots/:sourceHash/*', (c) => {
    const sourceHash = LocalAppSourceHashSchema.safeParse(c.req.param('sourceHash'));
    if (!sourceHash.success) return c.json({ error: 'Invalid snapshot hash' }, 400);
    const preview = service.localApps.resolveSnapshotPreview(c.req.param('token'), sourceHash.data);
    if (!preview) return c.json({ error: 'Preview not found' }, 404);
    return servePreviewAsset(
      c,
      preview,
      `/api/local-apps/preview/${preview.previewToken}/snapshots/${sourceHash.data}/`,
      'private, max-age=31536000, immutable',
    );
  });
}

export function registerLocalAppsRoutes(app: Hono, deps: AuthenticatedRouteDeps): void {
  let dispatcher: Promise<CapabilityDispatcher> | undefined;
  const getCapabilities = () => dispatcher ??= import('../../../capabilities/runtime/product.js')
    .then(({ createProductDispatcher }) => createProductDispatcher(undefined, { getLocalApps: () => deps.service.localApps }));
  app.get('/api/local-apps', async (c) => {
    try { return c.json(await (await getCapabilities()).call('xopc.local_apps.list', {}, capabilityHttpContext(c))); }
    catch (error) { return capabilityHttpError(c, error); }
  });

  app.post('/api/local-apps', async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Invalid JSON body' }, 400);
    }
    if (typeof body.idea !== 'string' || !body.idea.trim()) {
      return c.json({ error: 'idea is required' }, 400);
    }
    if (body.name !== undefined && typeof body.name !== 'string') {
      return c.json({ error: 'name must be a string' }, 400);
    }
    const appDetail = deps.service.localApps.create({
      name: typeof body.name === 'string' && body.name.trim() ? body.name.trim() : undefined,
      idea: body.idea,
      description: typeof body.description === 'string' ? body.description : undefined,
    });
    const principal = getGatewayPrincipal(c);
    if (hasGatewayScope(principal.scopes, 'gateway.admin')) {
      return c.json({ app: appDetail }, 201);
    }
    const { draftPreviewUrl: _draftPreviewUrl, ...nonAdminApp } = appDetail;
    return c.json({ app: nonAdminApp }, 201);
  });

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
      return c.json(result);
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:id', async (c) => {
    try { return c.json(await (await getCapabilities()).call('xopc.local_apps.get', { id: c.req.param('id') }, capabilityHttpContext(c))); }
    catch (error) { return capabilityHttpError(c, error); }
  });

  app.patch('/api/local-apps/:id', async (c) => {
    try {
      const body = await c.req.json<Record<string, unknown>>().catch(() => {
        throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body');
      });
      if (body.name !== undefined && typeof body.name !== 'string') {
        throw new CapabilityError('INVALID_INPUT', 'name must be a string');
      }
      if (body.description !== undefined && typeof body.description !== 'string') {
        throw new CapabilityError('INVALID_INPUT', 'description must be a string');
      }
      const appDetail = deps.service.localApps.updateMetadata(c.req.param('id'), {
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(typeof body.description === 'string' ? { description: body.description } : {}),
      });
      return c.json({ app: appDetail });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.delete('/api/local-apps/:id', (c) => {
    try {
      return c.json(deps.service.localApps.deleteDraft(c.req.param('id')));
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.get('/api/local-apps/:id/snapshots/:sourceHash', (c) => {
    const sourceHash = LocalAppSourceHashSchema.safeParse(c.req.param('sourceHash'));
    if (!sourceHash.success) return c.json({ error: 'Invalid snapshot hash' }, 400);
    const snapshot = deps.service.localApps.getSnapshot(c.req.param('id'), sourceHash.data);
    return snapshot ? c.json({ snapshot }) : c.json({ error: 'Snapshot not found' }, 404);
  });

  app.post('/api/local-apps/:id/validate', async (c) => {
    try { return c.json(await (await getCapabilities()).call('xopc.local_apps.validate', { id: c.req.param('id') }, capabilityHttpContext(c))); }
    catch (error) { return capabilityHttpError(c, error); }
  });

  app.post('/api/local-apps/:id/fix-guidance', async (c) => {
    try {
      const body = await c.req.json().catch(() => {
        throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body');
      });
      const guidance = deps.service.localApps.getFixGuidance(
        c.req.param('id'),
        parseLocalAppFixGuidanceInput(body),
      );
      return c.json({ guidance });
    } catch (error) {
      return capabilityHttpError(c, error);
    }
  });

  app.post('/api/local-apps/:id/acceptance-runs', async (c) => {
    try {
      const body = await c.req.json().catch(() => { throw new CapabilityError('INVALID_INPUT', 'Invalid JSON body'); });
      const caller = capabilityHttpContext(c);
      const operation = 'xopc.local_apps.record_acceptance';
      const capabilities = await getCapabilities();
      return c.json(await capabilities.call(operation, { ...body, id: c.req.param('id') }, caller, {
        ...capabilities.describe(operation, caller), idempotencyKey: c.req.header('idempotency-key') ?? randomUUID(),
      }), 201);
    } catch (error) { return capabilityHttpError(c, error); }
  });

  app.post('/api/local-apps/:id/install', async (c) => {
    const appDetail = await deps.service.localApps.install(c.req.param('id'));
    return c.json({ app: appDetail });
  });

  app.post('/api/local-apps/:id/releases/:releaseId/rollback', async (c) => {
    const appDetail = await deps.service.localApps.rollback(
      c.req.param('id'),
      c.req.param('releaseId'),
    );
    return c.json({ app: appDetail });
  });

  app.post('/api/local-apps/:id/enable', async (c) => {
    const appDetail = await deps.service.localApps.setEnabled(c.req.param('id'), true);
    return c.json({ app: appDetail });
  });

  app.post('/api/local-apps/:id/disable', async (c) => {
    const appDetail = await deps.service.localApps.setEnabled(c.req.param('id'), false);
    return c.json({ app: appDetail });
  });

  app.delete('/api/local-apps/:id/install', async (c) => {
    const appDetail = await deps.service.localApps.uninstall(c.req.param('id'));
    return c.json({ app: appDetail });
  });
}
