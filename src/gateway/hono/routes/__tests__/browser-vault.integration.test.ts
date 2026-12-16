import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

import type { ManagedBrowserLiveHandle } from '../../../../browser/drivers/browser-driver.js';
import { ManagedBrowserLiveRuntime } from '../../../../browser/managed-live-runtime.js';
import { BrowserVaultService } from '../../../../browser/vault/browser-vault.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { BrowserPreviewRuntime } from '../../../../realtime/browser-preview.js';
import { createConversation } from '../../../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../storage/sqlite/connection.js';
import { createHonoApp } from '../../app.js';
import type { GatewayService } from '../../../service.js';

it('manages encrypted vault credentials and enforces takeover ownership and exact origin on vault-fill', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-vault-route-'));
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase(join(dir, 'test.db'));

  const conversation = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'vault-live' });
  const auth = { mode: 'token' as const, token: 'vault-test-token' };
  const config = ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'playwright', headless: true } } });
  const browserVault = new BrowserVaultService({ credentialsDir: join(dir, 'credentials') });

  let liveUrl = 'https://kyfw.12306.cn/otn/resources/login.html';
  const fillCredentials = vi.fn(async (_origin: string, _creds: { username: string; password: string }) => ({
    filledUsername: true,
    filledPassword: true,
  }));
  const fillTotpCode = vi.fn(async (_origin: string, _code: string) => ({ filled: true }));
  const handle: ManagedBrowserLiveHandle = {
    sessionId: 'pw-vault-1',
    getViewport: () => ({ width: 1280, height: 720, dpr: 1, preset: 'desktop', version: 1 }),
    getUrl: () => liveUrl,
    getTitle: async () => '12306 Login',
    startScreencast: async () => async () => {},
    dispatchInput: async () => {},
    fillCredentials,
    fillTotpCode,
    invalidateRefs: () => {},
  };

  const managedBrowserLive = new ManagedBrowserLiveRuntime({
    isRunActive: () => true,
    waitForIdle: async () => {},
    pinSession: () => {},
    unpinSession: () => {},
    resumeBrowserAssistance: () => {},
  });
  managedBrowserLive.setSource(conversation.key, {
    browserSessionId: 'pw-vault-1',
    handle,
    url: liveUrl,
    title: '12306 Login',
  });

  const service = {
    getResolvedAuth: () => auth,
    currentConfig: config,
    browserVault,
    managedBrowserLive,
    browserPreviews: new BrowserPreviewRuntime(),
    endpointTools: { registry: { list: () => [], get: () => undefined } },
    realtime: { disconnectPrincipal: () => {} },
    voiceRealtime: { disconnectPrincipal: () => {} },
    noteRecordingLiveStreams: { disconnectPrincipal: () => {} },
    getExtensionLoader: () => null,
    isGatewayReady: () => true,
    getHealth: () => ({ status: 'healthy' }),
  } as unknown as GatewayService;

  const app = createHonoApp({ service });
  const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

  try {
    // 1. Unauthenticated access is rejected.
    expect((await app.request('/api/browser/vault')).status).toBe(401);

    // 2. Create credential and verify plaintext password is never returned.
    const createRes = await app.request('/api/browser/vault', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        origin: 'https://kyfw.12306.cn/otn/resources/login.html',
        label: '12306 个人账号',
        username: '13812348888',
        password: 'MyUltraSecretPassword!',
        policy: 'ask',
      }),
    });
    expect(createRes.status).toBe(201);
    const createRaw = await createRes.text();
    expect(createRaw).not.toContain('MyUltraSecretPassword!');
    const created = (JSON.parse(createRaw) as { payload: { entry: { id: string; origin: string; usernameHint: string } } }).payload.entry;
    expect(created.origin).toBe('https://kyfw.12306.cn');
    expect(created.usernameHint).toBe('138****8888');

    // 3. List by origin returns matching entry without password.
    const listRes = await app.request('/api/browser/vault?origin=https%3A%2F%2Fkyfw.12306.cn', { headers });
    expect(listRes.status).toBe(200);
    const listRaw = await listRes.text();
    expect(listRaw).not.toContain('MyUltraSecretPassword!');
    expect((JSON.parse(listRaw) as { payload: { entries: unknown[] } }).payload.entries).toHaveLength(1);

    // 4. Vault fill fails before user takes over browser.
    const fillWithoutTakeover = await app.request(`/api/browser/managed/${conversation.key}/vault-fill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'web-1', epoch: 1, credentialId: created.id }),
    });
    expect(fillWithoutTakeover.status).toBe(409);
    expect(fillCredentials).not.toHaveBeenCalled();

    // 5. User takes over -> vault fill succeeds and injects credentials directly.
    const takeoverRes = await app.request(`/api/browser/managed/${conversation.key}/takeover`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'web-1', browserSessionId: 'pw-vault-1' }),
    });
    expect(takeoverRes.status).toBe(200);
    const epoch = ((await takeoverRes.json()) as { payload: { controlEpoch: number } }).payload.controlEpoch;

    const fillRes = await app.request(`/api/browser/managed/${conversation.key}/vault-fill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'web-1', epoch, credentialId: created.id }),
    });
    expect(fillRes.status).toBe(200);
    const fillRaw = await fillRes.text();
    expect(fillRaw).not.toContain('MyUltraSecretPassword!');
    expect(JSON.parse(fillRaw)).toMatchObject({
      ok: true,
      payload: { credentialId: created.id, origin: 'https://kyfw.12306.cn', filledUsername: true, filledPassword: true },
    });
    expect(fillCredentials).toHaveBeenCalledWith('https://kyfw.12306.cn', {
      username: '13812348888',
      password: 'MyUltraSecretPassword!',
    });

    // 6. Cross-origin navigation blocks vault fill with 409 VAULT_ORIGIN_MISMATCH.
    liveUrl = 'https://phishing.example.test/login';
    const crossOriginFill = await app.request(`/api/browser/managed/${conversation.key}/vault-fill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'web-1', epoch, credentialId: created.id }),
    });
    expect(crossOriginFill.status).toBe(409);
    await expect(crossOriginFill.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'VAULT_ORIGIN_MISMATCH' },
    });

    // 7. Update & Delete entry cleanly.
    const patchRes = await app.request(`/api/browser/vault/${created.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ policy: 'manual_only', label: '12306 主账号' }),
    });
    expect(patchRes.status).toBe(200);
    await expect(patchRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { entry: { id: created.id, policy: 'manual_only', label: '12306 主账号' } },
    });

    const delRes = await app.request(`/api/browser/vault/${created.id}`, { method: 'DELETE', headers });
    expect(delRes.status).toBe(200);
    expect(browserVault.list()).toHaveLength(0);

    // 8. Phase 3: CSV import, external provider status, and TOTP 2FA fill during takeover.
    liveUrl = 'https://github.com/sessions/two-factor';
    const importRes = await app.request('/api/browser/vault/import-csv', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        csv: [
          'name,url,username,password,totp',
          'GitHub,https://github.com/login,alice@example.com,GhSecret99!,JBSWY3DPEHPK3PXP',
          'Alipay,https://auth.alipay.com,pay@example.com,PaySecret88!,',
        ].join('\n'),
      }),
    });
    expect(importRes.status).toBe(200);
    await expect(importRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { imported: 2, updated: 0 },
    });
    const ghEntry = browserVault.matchOrigin('https://github.com')[0]!;
    expect(ghEntry.hasTotp).toBe(true);
    const alipayEntry = browserVault.matchOrigin('https://auth.alipay.com')[0]!;
    expect(alipayEntry.policy).toBe('manual_only');
    expect(alipayEntry.sensitiveOrigin).toBe(true);

    const totpRes = await app.request(`/api/browser/managed/${conversation.key}/vault-totp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'web-1', epoch, credentialId: ghEntry.id }),
    });
    expect(totpRes.status).toBe(200);
    const totpRaw = await totpRes.text();
    expect(totpRaw).not.toContain('JBSWY3DPEHPK3PXP');
    expect(JSON.parse(totpRaw)).toMatchObject({
      ok: true,
      payload: { credentialId: ghEntry.id, origin: 'https://github.com', filled: true, period: 30 },
    });
    expect(fillTotpCode).toHaveBeenCalledWith('https://github.com', expect.stringMatching(/^\d{6}$/));

    const providersRes = await app.request('/api/browser/vault/providers', { headers });
    expect(providersRes.status).toBe(200);
    await expect(providersRes.json()).resolves.toMatchObject({
      ok: true,
      payload: {
        providers: [
          expect.objectContaining({ id: 'onepassword', cli: 'op', mode: 'read_only' }),
          expect.objectContaining({ id: 'bitwarden', cli: 'bw', mode: 'read_only' }),
        ],
      },
    });
  } finally {
    managedBrowserLive.close();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  }
});
