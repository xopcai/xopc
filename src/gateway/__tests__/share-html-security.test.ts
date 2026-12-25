import { useTestDatabase } from '../../storage/sqlite/__tests__/test-database.js';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { getShareStore, resetShareStoreForTests } from '../../share/share-store.js';
import { createHonoApp } from '../hono/app.js';
import { hasOpaqueSandboxCsp, SHARED_HTML_CSP } from '../security/csp.js';
import { isTunnelPublicRoute, TUNNEL_INGRESS } from '../security/tunnel-ingress.js';
import type { GatewayService } from '../service.js';

useTestDatabase();

describe('shared HTML through the gateway security middleware', () => {
  let root: string;
  let previousStateDir: string | undefined;
  const html = '<!doctype html><body><button onclick="this.textContent = 2">1</button><script>document.body.dataset.ready = "yes"</script>';

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'xopc-share-csp-')));
    previousStateDir = process.env.XOPC_STATE_DIR;
    process.env.XOPC_STATE_DIR = root;
    resetShareStoreForTests();
    mkdirSync(join(root, 'workspace'));
    writeFileSync(join(root, 'workspace', 'course.html'), html);
  });

  afterEach(() => {
    resetShareStoreForTests();
    if (previousStateDir === undefined) delete process.env.XOPC_STATE_DIR;
    else process.env.XOPC_STATE_DIR = previousStateDir;
    rmSync(root, { recursive: true, force: true });
  });

  function createApp(inlinePreviewMimes = ['text/html']) {
    return createHonoApp({ service: {
      currentConfig: ConfigSchema.parse({ gateway: { share: { inlinePreviewMimes } } }),
      getHealth: () => ({ status: 'healthy' }),
      getResolvedAuth: () => ({ mode: 'token', token: 'test-token' }),
    } as unknown as GatewayService });
  }

  async function createShare(kind: 'file' | 'directory' = 'file') {
    return getShareStore().create({
      path: kind === 'file' ? 'course.html' : '.',
      kind,
      workspaceRoot: join(root, 'workspace'),
      gatewayTokenHash: 'test-hash',
    });
  }

  it.each(['file', 'directory'] as const)('allows inline scripts in %s HTML while isolating the console origin', async (kind) => {
    const record = await createShare(kind);
    const path = kind === 'file'
      ? `/s/${record.token}?inline=1`
      : `/s/${record.token}/file?path=course.html&inline=1`;
    const response = await createApp().request(path);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(html);
    expect(response.headers.get('content-disposition')).toContain('inline;');
    const csp = response.headers.get('content-security-policy')!;
    expect(csp).toContain("script-src 'unsafe-inline' https:");
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('keeps downloads, expired shares, and the console under the default CSP', async () => {
    const record = await createShare();
    const app = createApp();
    const download = await app.request(`/s/${record.token}/download`, { method: 'POST' });
    expect(download.headers.get('content-disposition')).toContain('attachment;');
    expect(download.headers.get('content-security-policy')).toContain("script-src 'self';");
    await download.text();
    getShareStore().revoke(record.id);
    const expired = await app.request(`/s/${record.token}?inline=1`);
    expect(expired.status).toBe(410);
    expect(expired.headers.get('content-security-policy')).toContain("script-src 'self';");
    expect((await app.request('/health')).headers.get('content-security-policy')).toContain("script-src 'self';");
  });

  it('respects the configured MIME whitelist', async () => {
    const record = await createShare();
    const response = await createApp(['image/png']).request(`/s/${record.token}?inline=1`);
    expect(response.headers.get('content-disposition')).toBeNull();
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self';");
    expect(await response.text()).not.toContain('dataset.ready');
  });

  it('keeps FRP landing page popups and forms working under an opaque sandbox without weakening inline HTML CSP', async () => {
    const record = await createShare('file');
    const app = createApp();
    const landing = await app.fetch(
      new Request(`https://demo.frp.xopc.ai/s/${record.token}`),
      { [TUNNEL_INGRESS]: true },
    );
    expect(landing.status).toBe(200);
    const landingCsp = landing.headers.get('content-security-policy')!;
    expect(landingCsp).toContain('sandbox');
    expect(landingCsp).toContain('allow-popups');
    expect(landingCsp).toContain('allow-popups-to-escape-sandbox');
    expect(landingCsp).toContain("form-action 'self' https:");
    expect(landingCsp).not.toContain('allow-same-origin');

    const inline = await app.fetch(
      new Request(`https://demo.frp.xopc.ai/s/${record.token}?inline=1`),
      { [TUNNEL_INGRESS]: true },
    );
    expect(inline.status).toBe(200);
    const inlineCsp = inline.headers.get('content-security-policy')!;
    expect(inlineCsp).toBe(SHARED_HTML_CSP);
    expect(inlineCsp).not.toContain('allow-same-origin');
  });

  it('uses &dl=1 for directory share child download links and allows FRP media playback POSTs', async () => {
    const record = await createShare('directory');
    const landing = await createApp().request(`/s/${record.token}`);
    expect(landing.status).toBe(200);
    const htmlBody = await landing.text();
    expect(htmlBody).toContain(`/s/${record.token}/file?path=course.html&amp;dl=1`);
    expect(htmlBody).not.toContain('?path=course.html?dl=1');
    expect(isTunnelPublicRoute('POST', `/s/${record.token}/playback`)).toBe(true);

    writeFileSync(join(root, 'workspace', 'clip.mp4'), 'fake-mp4-bytes');
    const mediaRecord = await getShareStore().create({
      path: 'clip.mp4',
      kind: 'file',
      workspaceRoot: join(root, 'workspace'),
      gatewayTokenHash: 'test-hash',
    });
    const playback = await createApp().fetch(
      new Request(`https://demo.frp.xopc.ai/s/${mediaRecord.token}/playback`, { method: 'POST' }),
      { [TUNNEL_INGRESS]: true },
    );
    expect(playback.status).toBe(200);
    const playbackCsp = playback.headers.get('content-security-policy')!;
    expect(playbackCsp).toContain("media-src 'self' https:");
    expect(playbackCsp).toContain("form-action 'self' https:");
    expect(playbackCsp).toContain('sandbox');
    expect(playbackCsp).not.toContain('allow-same-origin');
  });

  it('keeps /api/* remote sandbox strict (without allow-popups) and validates hasOpaqueSandboxCsp edge cases', async () => {
    const apiHealth = await createApp().fetch(
      new Request('https://demo.frp.xopc.ai/api/health'),
      { [TUNNEL_INGRESS]: true },
    );
    expect(apiHealth.status).toBe(200);
    const apiCsp = apiHealth.headers.get('content-security-policy')!;
    expect(apiCsp).toContain('sandbox allow-downloads allow-forms allow-scripts allow-top-navigation-by-user-activation');
    expect(apiCsp).not.toContain('allow-popups');

    expect(hasOpaqueSandboxCsp(null)).toBe(false);
    expect(hasOpaqueSandboxCsp("default-src 'self'")).toBe(false);
    expect(hasOpaqueSandboxCsp("sandbox; default-src 'none'")).toBe(true);
    expect(hasOpaqueSandboxCsp('sandbox allow-same-origin allow-scripts')).toBe(false);
    expect(hasOpaqueSandboxCsp('sandbox allow-same-origin; sandbox')).toBe(false);
    expect(hasOpaqueSandboxCsp("default-src 'self', sandbox allow-scripts")).toBe(true);
    expect(hasOpaqueSandboxCsp('sandbox-foo allow-scripts')).toBe(false);
  });
});
