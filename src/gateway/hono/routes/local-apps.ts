import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { relative, resolve } from 'node:path';

import type { Context, Hono } from 'hono';
import { LocalAppSourceHashSchema } from '@xopcai/gateway-contract';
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
  "form-action 'none'; " +
  "sandbox allow-scripts allow-forms";

function servePreviewAsset(
  c: Context,
  preview: LocalAppPreviewTarget,
  prefix: string,
  cacheControl: string,
): Response {
  const origin = c.req.header('origin');
  let requestOrigin = '';
  try {
    requestOrigin = new URL(c.req.url).origin;
  } catch {
    requestOrigin = '';
  }
  const allowedOrigin = origin === 'null' ? 'null' : (origin && origin === requestOrigin ? origin : undefined);
  const cors: Record<string, string> = allowedOrigin
    ? { 'Access-Control-Allow-Origin': allowedOrigin, Vary: 'Origin' }
    : { Vary: 'Origin' };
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

  app.get('/api/local-apps/:id', async (c, next) => {
    const id = c.req.param('id');
    if (id === 'store' || id === 'mobile-jobs') return next();
    try { return c.json(await (await getCapabilities()).call('xopc.local_apps.get', { id }, capabilityHttpContext(c))); }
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

  app.post('/api/local-apps/:id/install', async (c, next) => {
    if (c.req.param('id') === 'store') return next();
    const appDetail = await deps.service.localApps.install(c.req.param('id'));
    deps.service.markCloudStateDirty?.('local_app_install');
    return c.json({ app: appDetail });
  });

  app.post('/api/local-apps/:id/releases/:releaseId/rollback', async (c) => {
    const appDetail = await deps.service.localApps.rollback(
      c.req.param('id'),
      c.req.param('releaseId'),
    );
    deps.service.markCloudStateDirty?.('local_app_rollback');
    return c.json({ app: appDetail });
  });

  app.post('/api/local-apps/:id/enable', async (c) => {
    const appDetail = await deps.service.localApps.setEnabled(c.req.param('id'), true);
    deps.service.markCloudStateDirty?.('local_app_enable');
    return c.json({ app: appDetail });
  });

  app.post('/api/local-apps/:id/disable', async (c) => {
    const appDetail = await deps.service.localApps.setEnabled(c.req.param('id'), false);
    deps.service.markCloudStateDirty?.('local_app_disable');
    return c.json({ app: appDetail });
  });

  app.delete('/api/local-apps/:id/install', async (c) => {
    const appDetail = await deps.service.localApps.uninstall(c.req.param('id'));
    deps.service.markCloudStateDirty?.('local_app_uninstall');
    return c.json({ app: appDetail });
  });
}
