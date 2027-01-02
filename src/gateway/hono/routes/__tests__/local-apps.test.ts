import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';

import type { GatewayService } from '../../../service.js';
import { setGatewayPrincipal } from '../../../security/gateway-principal.js';
import type { GatewayScope } from '../../../security/gateway-scopes.js';
import { gatewayScopes } from '../../middleware/scopes.js';

import { registerLocalAppStoreRoutes } from '../local-app-store.js';
import { registerLocalAppsRoutes, registerPublicLocalAppPreviewRoutes } from '../local-apps.js';

describe('local app preview routes', () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it('serves token-scoped assets with sandbox and opaque-origin headers', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-local-app-preview-'));
    roots.push(root);
    mkdirSync(join(root, 'ui'), { recursive: true });
    writeFileSync(join(root, 'ui', 'index.html'), '<!doctype html><script type="module" src="./app.js"></script>');
    writeFileSync(join(root, 'ui', 'app.js'), 'document.body.dataset.ready = "true";');
    const service = {
      localApps: {
        resolveDraftPreview: (token: string) => token === 'valid-token'
          ? { app: {}, previewToken: token, uiRoot: root }
          : null,
      },
    } as unknown as GatewayService;
    const app = new Hono();
    registerPublicLocalAppPreviewRoutes(app, service);

    const response = await app.request('/api/local-apps/preview/valid-token/draft/ui/app.js', {
      headers: { Origin: 'null' },
    });

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('dataset.ready');
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(response.headers.get('access-control-allow-origin')).toBe('null');
  });

  it('injects a CSP-authorized runtime diagnostics bridge into preview HTML', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-local-app-preview-'));
    roots.push(root);
    mkdirSync(join(root, 'ui'), { recursive: true });
    mkdirSync(join(root, '.xopc'), { recursive: true });
    writeFileSync(join(root, 'ui', 'index.html'), '<!doctype html><html><head></head><body></body></html>');
    writeFileSync(join(root, '.xopc', 'acceptance.json'), JSON.stringify({
      schemaVersion: 1,
      scenarios: [{ id: 'open', name: 'Open app', steps: [{ action: 'click', target: 'open' }] }],
    }));
    const service = {
      localApps: {
        resolveDraftPreview: () => ({ app: {}, previewToken: 'valid-token', uiRoot: root }),
      },
    } as unknown as GatewayService;
    const app = new Hono();
    registerPublicLocalAppPreviewRoutes(app, service);

    const response = await app.request('/api/local-apps/preview/valid-token/draft/ui/index.html');
    const html = await response.text();

    expect(html).toContain('data-xopc-runtime-bridge');
    expect(html).toContain('name="xopc-local-app-acceptance"');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self' 'sha256-");
  });

  it('does not reveal previews for unknown tokens', async () => {
    const service = { localApps: { resolveDraftPreview: () => null } } as unknown as GatewayService;
    const app = new Hono();
    registerPublicLocalAppPreviewRoutes(app, service);

    const response = await app.request('/api/local-apps/preview/unknown/draft/ui/index.html');

    expect(response.status).toBe(404);
  });

  it('denies preview assets that escape through a symbolic link', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-local-app-preview-'));
    const outside = mkdtempSync(join(tmpdir(), 'xopc-local-app-outside-'));
    roots.push(root, outside);
    writeFileSync(join(outside, 'secret.txt'), 'secret');
    symlinkSync(join(outside, 'secret.txt'), join(root, 'escape.txt'));
    const service = {
      localApps: {
        resolveDraftPreview: () => ({ app: {}, previewToken: 'valid-token', uiRoot: root }),
      },
    } as unknown as GatewayService;
    const app = new Hono();
    registerPublicLocalAppPreviewRoutes(app, service);

    const response = await app.request('/api/local-apps/preview/valid-token/draft/escape.txt');

    expect(response.status).toBe(403);
  });

  it('serves immutable snapshot assets from the requested source hash', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-local-app-snapshot-'));
    roots.push(root);
    mkdirSync(join(root, 'ui'), { recursive: true });
    writeFileSync(join(root, 'ui', 'app.js'), 'document.body.dataset.snapshot = "true";');
    const sourceHash = 'a'.repeat(64);
    const service = {
      localApps: {
        resolveSnapshotPreview: (token: string, hash: string) => token === 'valid-token' && hash === sourceHash
          ? { app: {}, previewToken: token, uiRoot: root }
          : null,
      },
    } as unknown as GatewayService;
    const app = new Hono();
    registerPublicLocalAppPreviewRoutes(app, service);

    const response = await app.request(`/api/local-apps/preview/valid-token/snapshots/${sourceHash}/ui/app.js`);

    expect(response.status).toBe(200);
    expect(await response.text()).toContain('dataset.snapshot');
    expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
  });
});

describe('local apps mobile scope routes', () => {
  const sampleRecord = {
    id: 'app-1',
    extensionId: 'local-habits-1234abcd',
    projectId: 'proj-1',
    name: '习惯打卡',
    description: '每日打卡',
    idea: '做一个习惯打卡应用',
    status: 'preview_ready' as const,
    workspaceRoot: '/tmp/local-apps/local-habits-1234abcd',
    draftVersion: 1,
    installationState: 'not_installed' as const,
    enabled: false,
    createdAt: 1700000000000,
    updatedAt: 1700000000000,
  };
  const sampleDetail = {
    ...sampleRecord,
    draftPreviewUrl: '/api/local-apps/preview/secret-token/draft/ui/index.html',
    permissions: [],
    releases: [],
    acceptanceRuns: [],
  };

  function createScopedApp(scopes: readonly GatewayScope[]) {
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, { kind: 'device', principalId: 'phone-1', scopes });
      await next();
    });
    app.use('*', gatewayScopes());
    const deps = {
      service: {
        localApps: {
          list: () => [sampleRecord],
          create: () => sampleDetail,
          get: () => sampleDetail,
          install: async () => sampleDetail,
          listStoreApps: async () => ({
            items: [{
              name: 'morning-brief',
              displayName: '晨间简报',
              description: '每日聚焦',
              categories: ['daily'],
              tags: [],
              latestVersion: '1.0.0',
              downloads: 10,
              verified: true,
              source: 'local-catalog',
              riskTier: 'local-only',
              permissions: ['theme', 'storage'],
              collections: ['priorities'],
              recommendedMobilePin: true,
              updateAvailable: false,
            }],
            source: 'local-catalog',
            storeReachable: false,
            meta: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
          }),
          getStoreAppDetail: async (name: string) => name === 'morning-brief' ? {
            name: 'morning-brief',
            displayName: '晨间简报',
            description: '每日聚焦',
            categories: ['daily'],
            tags: [],
            latestVersion: '1.0.0',
            downloads: 10,
            verified: true,
            source: 'local-catalog',
            riskTier: 'local-only',
            permissions: ['theme', 'storage'],
            collections: ['priorities'],
            recommendedMobilePin: true,
            updateAvailable: false,
          } : null,
          installFromStore: async (opts: { verifiedOnly?: boolean }) => {
            if (opts.verifiedOnly === false) {
              return { app: sampleDetail, alreadyInstalled: false };
            }
            return { app: sampleDetail, alreadyInstalled: false };
          },
          upgradeFromStore: async () => sampleDetail,
          removeStoreApp: async (_id: string, opts: { deleteRecords?: boolean }) => ({
            removed: true,
            appId: 'app-1',
            extensionId: sampleRecord.extensionId,
            deletedRecords: Boolean(opts.deleteRecords),
          }),
        },
      },
    } as never;
    registerLocalAppStoreRoutes(app, deps);
    registerLocalAppsRoutes(app, deps);
    return app;
  }

  const workspaceScopes = ['workspace.read', 'workspace.write'] as const;

  it('allows workspace-scoped mobile clients to list and create apps without exposing draft preview URLs', async () => {
    const app = createScopedApp(workspaceScopes);

    const listRes = await app.request('/api/local-apps');
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual({ apps: [sampleRecord] });

    const createRes = await app.request('/api/local-apps', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '习惯打卡', idea: '做一个习惯打卡应用' }),
    });
    expect(createRes.status).toBe(201);
    const createdBody = await createRes.json() as { app: Record<string, unknown> };
    expect(createdBody.app.id).toBe('app-1');
    expect(createdBody.app.draftPreviewUrl).toBeUndefined();
  });

  it('still returns draft preview URLs to gateway admins on create and blocks workspace-scoped devices from admin routes', async () => {
    const adminApp = createScopedApp(['gateway.admin']);
    const createRes = await adminApp.request('/api/local-apps', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idea: '做一个习惯打卡应用' }),
    });
    expect(createRes.status).toBe(201);
    const adminBody = await createRes.json() as { app: Record<string, unknown> };
    expect(adminBody.app.draftPreviewUrl).toBe(sampleDetail.draftPreviewUrl);

    const mobileApp = createScopedApp(workspaceScopes);
    expect((await mobileApp.request('/api/local-apps/app-1')).status).toBe(403);
    expect((await mobileApp.request('/api/local-apps/app-1/install', { method: 'POST' })).status).toBe(403);

    const readOnlyApp = createScopedApp(['workspace.read']);
    expect((await readOnlyApp.request('/api/local-apps')).status).toBe(200);
    expect((await readOnlyApp.request('/api/local-apps', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idea: '做一个习惯打卡应用' }),
    })).status).toBe(403);
  });

  it('serves store app catalog, detail, install, upgrade, and remove to workspace-scoped mobile without leaking draftPreviewUrl', async () => {
    const mobileApp = createScopedApp(workspaceScopes);

    const catalogRes = await mobileApp.request('/api/local-apps/store');
    expect(catalogRes.status).toBe(200);
    const catalog = await catalogRes.json() as { items: Array<{ name: string }> };
    expect(catalog.items[0]?.name).toBe('morning-brief');

    const detailRes = await mobileApp.request('/api/local-apps/store/morning-brief');
    expect(detailRes.status).toBe(200);

    const installRes = await mobileApp.request('/api/local-apps/store/install', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ packageName: 'morning-brief' }),
    });
    expect(installRes.status).toBe(201);
    const installed = await installRes.json() as { app: Record<string, unknown>; alreadyInstalled: boolean };
    expect(installed.app.id).toBe('app-1');
    expect(installed.app.draftPreviewUrl).toBeUndefined();

    const upgradeRes = await mobileApp.request('/api/local-apps/app-1/upgrade', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(upgradeRes.status).toBe(200);
    const upgraded = await upgradeRes.json() as { app: Record<string, unknown> };
    expect(upgraded.app.draftPreviewUrl).toBeUndefined();

    const removeRes = await mobileApp.request('/api/local-apps/app-1/store?deleteRecords=1', {
      method: 'DELETE',
    });
    expect(removeRes.status).toBe(200);
    expect(await removeRes.json()).toMatchObject({ removed: true, deletedRecords: true });
  });
});
