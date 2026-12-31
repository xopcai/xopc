import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';

import type { ManagedBrowserLiveHandle } from '../../../../browser/drivers/browser-driver.js';
import { ManagedBrowserLiveRuntime } from '../../../../browser/managed-live-runtime.js';
import { BrowserVaultService } from '../../../../browser/vault/browser-vault.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { BrowserPreviewRuntime } from '../../../../realtime/browser-preview.js';
import { createConversation } from '../../../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../storage/sqlite/connection.js';
import { createDevice, issueDeviceTokenPair } from '../../../../storage/sqlite/index.js';
import { signedDeviceHeaders } from '../../../security/__tests__/signed-device-headers.js';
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

  const gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  try {
    if (!gateway.listening) await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    const request = (path: string, init?: RequestInit) => fetch(`http://127.0.0.1:${address.port}${path}`, init);

    // 1. Unauthenticated access is rejected.
    expect((await request('/api/browser/vault')).status).toBe(401);

    // 2. Create credential and verify plaintext password is never returned.
    const createRes = await request('/api/browser/vault', {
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
    const listRes = await request('/api/browser/vault?origin=https%3A%2F%2Fkyfw.12306.cn', { headers });
    expect(listRes.status).toBe(200);
    const listRaw = await listRes.text();
    expect(listRaw).not.toContain('MyUltraSecretPassword!');
    expect(listRaw).not.toContain('13812348888');
    expect(JSON.parse(listRaw).payload.canManage).toBe(true);
    expect((JSON.parse(listRaw) as { payload: { entries: unknown[] } }).payload.entries).toHaveLength(1);

    // 4. Vault fill fails before user takes over browser.
    const fillWithoutTakeover = await request(`/api/browser/managed/${conversation.key}/vault-fill`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'web-1', epoch: 1, credentialId: created.id }),
    });
    expect(fillWithoutTakeover.status).toBe(409);
    expect(fillCredentials).not.toHaveBeenCalled();

    // 5. User takes over -> vault fill succeeds and injects credentials directly.
    const takeoverRes = await request(`/api/browser/managed/${conversation.key}/takeover`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'web-1', browserSessionId: 'pw-vault-1' }),
    });
    expect(takeoverRes.status).toBe(200);
    const epoch = ((await takeoverRes.json()) as { payload: { controlEpoch: number } }).payload.controlEpoch;

    const fillRes = await request(`/api/browser/managed/${conversation.key}/vault-fill`, {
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
    const crossOriginFill = await request(`/api/browser/managed/${conversation.key}/vault-fill`, {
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
    const patchRes = await request(`/api/browser/vault/${created.id}`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ policy: 'manual_only', label: '12306 主账号' }),
    });
    expect(patchRes.status).toBe(200);
    await expect(patchRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { entry: { id: created.id, policy: 'manual_only', label: '12306 主账号' } },
    });

    const delRes = await request(`/api/browser/vault/${created.id}`, { method: 'DELETE', headers });
    expect(delRes.status).toBe(200);
    expect(browserVault.list()).toHaveLength(0);

    // 8. Phase 3: CSV import, external provider status, and TOTP 2FA fill during takeover.
    liveUrl = 'https://github.com/sessions/two-factor';
    const importRes = await request('/api/browser/vault/import-csv', {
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

    const totpRes = await request(`/api/browser/managed/${conversation.key}/vault-totp`, {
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

    const prefix = `/api/browser/managed/${conversation.key}`;
    await request(`${prefix}/release`, { method: 'POST', headers, body: JSON.stringify({ clientId: 'web-1', epoch }) });
    const webControl = (action: string, data: object) => request(`${prefix}/${action}`, {
      method: 'POST', headers, body: JSON.stringify({ browserSessionId: 'pw-vault-1', ...data }),
    });
    expect((await webControl('takeover', { clientId: 'web-2' })).status).toBe(409);
    const resumed = await webControl('takeover', { clientId: 'web-1' });
    expect(resumed.status).toBe(200);
    expect((await webControl('handback', { clientId: 'web-1', epoch: (await resumed.json()).payload.controlEpoch })).status).toBe(200);
    for (const platform of ['ios', 'android', 'harmonyos'] as const) {
      const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const device = createDevice({
        displayName: platform, platform, publicKeyJwk: publicKey.export({ format: 'jwk' }), scopes: ['sessions.read', 'agents.run'],
      });
      const { accessToken } = issueDeviceTokenPair(device.id);
      const signed = (path: string, data?: object) => {
        const method = data ? 'POST' : 'GET';
        const body = data ? JSON.stringify(data) : undefined;
        return request(path, { method, body, headers: signedDeviceHeaders(privateKey, accessToken, path, method, body,
          data ? { 'Content-Type': 'application/json' } : {}) });
      };
      expect((await signed('/api/browser/vault')).status).toBe(409);
      expect((await signed('/api/browser/vault', {})).status).toBe(403);
      const clientId = platform + '-qa';
      const control = await signed(`${prefix}/takeover`, { clientId, browserSessionId: 'pw-vault-1' });
      expect(control.status).toBe(200);
      const lease = (await control.json()).payload;
      expect(lease.vaultOrigin).toBe('https://github.com');
      const query = new URLSearchParams({ conversationId: conversation.key, clientId, epoch: String(lease.controlEpoch),
        origin: lease.vaultOrigin });
      const list = () => signed(`/api/browser/vault?${query}`);
      const masked = await list();
      expect(masked.status).toBe(200);
      const result = await masked.text();
      expect(result).not.toMatch(/alice@example|GhSecret|JBSWY3D|alipay/);
      expect(JSON.parse(result).payload).toMatchObject({ entries: [{ id: ghEntry.id }], canManage: false });
      query.set('origin', alipayEntry.origin);
      expect((await list()).status).toBe(409);
      query.set('origin', lease.vaultOrigin);
      const fill = { clientId, epoch: lease.controlEpoch, credentialId: ghEntry.id };
      expect((await signed(`${prefix}/vault-fill`, fill)).status).toBe(200);
      expect((await signed(`${prefix}/vault-totp`, fill)).status).toBe(200);
      const savedDuringTakeover = await signed(`${prefix}/vault-save`, {
        clientId,
        epoch: lease.controlEpoch,
        username: `${platform}@example.com`,
        password: 'TakeoverMobileSecret!42',
        policy: 'ask',
      });
      expect(savedDuringTakeover.status).toBe(201);
      const savedRaw = await savedDuringTakeover.text();
      expect(savedRaw).not.toContain('TakeoverMobileSecret!42');
      const savedEntryId = JSON.parse(savedRaw).payload.entry.id as string;
      expect(browserVault.delete(savedEntryId)).toBe(true);
      expect((await signed(`${prefix}/handback`, { clientId, epoch: lease.controlEpoch, browserSessionId: 'pw-vault-1' })).status).toBe(200);
      expect((await list()).status).toBe(409);
      expect((await signed(`${prefix}/vault-fill`, fill)).status).toBe(409);
      expect((await signed(`${prefix}/vault-save`, {
        clientId,
        epoch: lease.controlEpoch,
        username: `${platform}@example.com`,
        password: 'ShouldNotSaveAfterHandback',
      })).status).toBe(409);
    }

    // Mobile device granted `vault.manage` can administer Vault & read audit log
    {
      const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const adminPhone = createDevice({
        displayName: 'Owner iPhone',
        platform: 'ios',
        publicKeyJwk: publicKey.export({ format: 'jwk' }),
        scopes: ['sessions.read', 'agents.run', 'vault.manage'],
      });
      const { accessToken } = issueDeviceTokenPair(adminPhone.id);
      const signedAdmin = (path: string, method: 'GET' | 'POST' | 'DELETE' = 'GET', data?: object) => {
        const body = data ? JSON.stringify(data) : undefined;
        return request(path, {
          method,
          body,
          headers: signedDeviceHeaders(privateKey, accessToken, path, method, body, data ? { 'Content-Type': 'application/json' } : {}),
        });
      };
      const allRes = await signedAdmin('/api/browser/vault');
      expect(allRes.status).toBe(200);
      const allJson = await allRes.json();
      expect(allJson.payload.canManage).toBe(true);
      expect(allJson.payload.keyProtection).toMatchObject({ backend: 'file' });
      const auditRes = await signedAdmin('/api/browser/vault/audit?limit=20');
      expect(auditRes.status).toBe(200);
      const auditRaw = await auditRes.text();
      expect(auditRaw).not.toContain('TakeoverMobileSecret!42');
      expect(auditRaw).not.toContain('GhSecret');
      const auditJson = JSON.parse(auditRaw);
      expect(auditJson.payload.entries.some((e: { action: string }) => e.action === 'takeover_save')).toBe(true);
      expect(auditJson.payload.entries.some((e: { action: string }) => e.action === 'fill_password')).toBe(true);
    }

    const providersRes = await request('/api/browser/vault/providers', { headers });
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
    gateway.close();
    managedBrowserLive.close();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('allows paired mobile devices with vault.manage to manage unified vault items and hydrate browser interactions', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-vault-mobile-'));
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase(join(dir, 'test.db'));

  const conv = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'mobile-vault' });
  const auth = { mode: 'token' as const, token: 'mobile-vault-token' };
  const config = ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'playwright', headless: true } } });
  const browserVault = new BrowserVaultService({ credentialsDir: join(dir, 'credentials') });

  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const device = createDevice({
    displayName: 'Test Phone',
    platform: 'harmonyos',
    publicKeyJwk: publicKey.export({ format: 'jwk' }),
    scopes: ['sessions.read', 'agents.run', 'vault.manage'],
  });
  const tokens = issueDeviceTokenPair(device.id);

  const service = {
    getResolvedAuth: () => auth,
    currentConfig: config,
    browserVault,
    browserPreviews: new BrowserPreviewRuntime(),
    endpointTools: { registry: { list: () => [] }, invocations: {} },
    realtime: { disconnectPrincipal: () => {} },
    voiceRealtime: { disconnectPrincipal: () => {} },
    noteRecordingLiveStreams: { disconnectPrincipal: () => {} },
    getExtensionLoader: () => null,
    isGatewayReady: () => true,
    getHealth: () => ({ status: 'healthy' }),
  } as unknown as GatewayService;

  const app = createHonoApp({ service });
  const gateway = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
  try {
    if (!gateway.listening) await once(gateway, 'listening');
    const address = gateway.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    const signed = async (path: string, init?: { method?: string; body?: string }) => {
      const method = init?.method ?? 'GET';
      const body = init?.body;
      const headers = signedDeviceHeaders(
        privateKey,
        tokens.accessToken,
        path,
        method,
        body,
        body ? { 'Content-Type': 'application/json' } : {},
      );
      return fetch(`http://127.0.0.1:${address.port}${path}`, {
        method,
        headers,
        ...(body ? { body } : {}),
      });
    };

    const createGeneric = await signed('/api/browser/vault/items', {
      method: 'POST',
      body: JSON.stringify({ kind: 'credential', title: 'Corp SSO', account: 'alice', password: 'secret-123' }),
    });
    expect(createGeneric.status).toBe(201);

    const createPersonal = await signed('/api/browser/vault/items', {
      method: 'POST',
      body: JSON.stringify({ kind: 'personal_info', detailKind: 'phone', value: '13800138000', owner: '本人' }),
    });
    expect(createPersonal.status).toBe(201);

    const listRes = await signed('/api/browser/vault/items');
    expect(listRes.status).toBe(200);
    await expect(listRes.json()).resolves.toMatchObject({
      ok: true,
      payload: {
        canManage: true,
        credentials: [expect.objectContaining({ title: 'Corp SSO' })],
        personalInfo: [expect.objectContaining({ detailKind: 'phone', owner: '本人' })],
      },
    });

    const interactionsRes = await signed(`/api/browser/conversations/${conv.key}/interactions`);
    expect(interactionsRes.status).toBe(200);
    await expect(interactionsRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { inputForms: [], takeovers: [] },
    });
  } finally {
    gateway.close();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  }
});
