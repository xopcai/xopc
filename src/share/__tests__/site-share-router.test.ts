import { Hono } from 'hono';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { GatewayService } from '../../gateway/service.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/connection.js';
import { createSiteShareMiddleware } from '../site-share-router.js';
import { getSiteShareStore, resetSiteShareStoreForTests } from '../site-share-store.js';

describe('site-share router and store security fixes', () => {
  const dirs: string[] = [];

  beforeEach(() => {
    resetSiteShareStoreForTests();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: ':memory:' });
  });

  afterEach(() => {
    resetSiteShareStoreForTests();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not shadow GET /site/:token/thumbnail inside createSiteShareMiddleware', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-site-router-'));
    dirs.push(root);
    writeFileSync(join(root, 'index.html'), '<h1>Hello</h1>', 'utf8');

    const store = getSiteShareStore();
    const record = await store.create({
      kind: 'static',
      path: '.',
      workspaceRoot: root,
      gatewayTokenHash: 'hash-1',
    });

    const serviceStub = {
      currentConfig: { gateway: { siteShare: { enabled: true } } },
    } as unknown as GatewayService;

    const app = new Hono();
    app.use('*', createSiteShareMiddleware(serviceStub));
    app.get('/site/:token/thumbnail', (c) => c.text(`thumb:${c.req.param('token')}`, 200));

    const thumbRes = await app.request(`http://127.0.0.1:18790/site/${record.token}/thumbnail`);
    expect(thumbRes.status).toBe(200);
    expect(await thumbRes.text()).toBe(`thumb:${record.token}`);

    const pageRes = await app.request(`http://127.0.0.1:18790/site/${record.token}/`);
    expect(pageRes.status).toBe(200);
    expect(await pageRes.text()).toContain('Hello');
  });

  it('invokes cleanup hook during revokeMany and rejects updating revoked site shares', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xopc-site-store-'));
    dirs.push(root);
    writeFileSync(join(root, 'index.html'), '<h1>Site</h1>', 'utf8');

    const store = getSiteShareStore();
    const onCleanup = vi.fn();
    store.setCleanupHook(onCleanup);

    const rec = await store.create({
      kind: 'static',
      path: '.',
      workspaceRoot: root,
      gatewayTokenHash: 'hash-1',
    });

    const count = store.revokeMany([rec.id]);
    expect(count).toBe(1);
    expect(onCleanup).toHaveBeenCalledWith(expect.objectContaining({ id: rec.id }));

    expect(() => store.update(rec.id, { extendTtlMs: 3_600_000 })).toThrow(/revoked/i);
  });
});
