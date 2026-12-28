import { generateKeyPairSync } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';

import { BROWSER_CONTROL_ENDPOINT_TOOL_NAME } from '@xopcai/browser-control-contract';

import { requireBrowserAssistance } from '../../../../browser/assistance.js';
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

it('supports in-chat assistance vault login and OTP across managed and Chrome extension targets without manual takeover', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-browser-assistance-vault-'));
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase(join(dir, 'test.db'));

  const managedConv = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'assist-managed' });
  const chromeConv = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'assist-chrome' });
  const auth = { mode: 'token' as const, token: 'assist-vault-token' };
  const config = ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'playwright', headless: true } } });
  const browserVault = new BrowserVaultService({ credentialsDir: join(dir, 'credentials') });

  let managedUrl = 'https://kyfw.12306.cn/otn/resources/login.html';
  const fillCredentials = vi.fn(async (_origin: string, _creds: { username: string; password: string }) => ({
    filledUsername: true,
    filledPassword: true,
  }));
  const fillTotpCode = vi.fn(async (_origin: string, _code: string) => ({ filled: true }));
  const resumeBrowserAssistance = vi.fn();
  const unpinSession = vi.fn();
  const statusUpdates: string[] = [];

  const handle: ManagedBrowserLiveHandle = {
    sessionId: 'pw-assist-1',
    getViewport: () => ({ width: 1280, height: 720, dpr: 1, preset: 'desktop', version: 1 }),
    getUrl: () => managedUrl,
    getTitle: async () => '12306 登录',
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
    unpinSession,
    resumeBrowserAssistance: (conversationId, waitId) => resumeBrowserAssistance(conversationId, waitId),
    onStatusChanged: (conversationId) => statusUpdates.push(conversationId),
  });
  managedBrowserLive.setSource(managedConv.key, {
    browserSessionId: 'pw-assist-1',
    handle,
    url: managedUrl,
    title: '12306 登录',
  });

  const invokeExtension = vi.fn(async (req: { arguments: { input: { kind?: string; origin?: string } } }) => ({
    content: [
      {
        type: 'json',
        value: {
          ok: true,
          receipt: {
            live: req.arguments.input.kind === 'totp'
              ? { filled: true }
              : { filledUsername: true, filledPassword: true },
          },
        },
      },
    ],
  }));

  const service = {
    getResolvedAuth: () => auth,
    currentConfig: config,
    browserVault,
    managedBrowserLive,
    browserPreviews: new BrowserPreviewRuntime(),
    endpointTools: {
      registry: {
        list: () => [],
        get: (id: string) => (id === 'chrome-ep-1' ? { endpointId: 'chrome-ep-1', displayName: 'Mac Chrome' } : undefined),
        getTool: (id: string, name: string) => (
          id === 'chrome-ep-1' && name === BROWSER_CONTROL_ENDPOINT_TOOL_NAME
            ? { descriptor: { name }, revision: 1 }
            : undefined
        ),
      },
      invocations: { invoke: invokeExtension },
    },
    resumeBrowserAssistance,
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

    // 1. Open login assistance wait on managed browser (cold start: Vault empty).
    const managedWait = requireBrowserAssistance(managedConv.key, 'run-m-1', 'tc-m-1', {
      browserSessionId: 'pw-assist-1',
      category: 'login',
      reason: '需要登录 12306',
      url: managedUrl,
      title: '12306 登录',
      formHints: { hasPasswordInput: true, hasOtpInput: false, hasQrLoginCue: true },
    });

    const previewRes = await request(`/api/browser/preview/${managedConv.key}`, { headers });
    expect(previewRes.status).toBe(200);
    await expect(previewRes.json()).resolves.toMatchObject({
      available: true,
      mode: 'managed',
      status: 'needs_user',
      assistanceId: managedWait.id,
      assistanceCategory: 'login',
      assistanceVaultAvailable: true,
      assistanceFormHints: { hasPasswordInput: true, hasOtpInput: false, hasQrLoginCue: true },
    });

    // 2. Listing assistance Vault works WITHOUT taking over the browser.
    const ctxRes = await request(`/api/browser/assistance/${managedConv.key}/vault?assistanceId=${managedWait.id}`, { headers });
    expect(ctxRes.status).toBe(200);
    await expect(ctxRes.json()).resolves.toMatchObject({
      ok: true,
      payload: {
        origin: 'https://kyfw.12306.cn',
        assistanceId: managedWait.id,
        mode: 'managed',
        category: 'login',
        entries: [],
      },
    });

    // Stale assistanceId is rejected.
    expect((await request(`/api/browser/assistance/${managedConv.key}/vault?assistanceId=stale-id`, { headers })).status).toBe(409);

    // 3. If page has no password fields yet, do not resume and do not save unverified credentials.
    fillCredentials.mockResolvedValueOnce({ filledUsername: false, filledPassword: false });
    const unfilledRes = await request(`/api/browser/assistance/${managedConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'direct',
        assistanceId: managedWait.id,
        username: '13800001234',
        password: 'ColdStartPassword!1',
        saveToVault: true,
      }),
    });
    expect(unfilledRes.status).toBe(200);
    await expect(unfilledRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { filledUsername: false, filledPassword: false, resumed: false },
    });
    expect(resumeBrowserAssistance).not.toHaveBeenCalled();
    expect(browserVault.list()).toHaveLength(0);

    // 4. Cold-start direct login succeeds, saves to Vault without leaking password, and resumes agent.
    const directRes = await request(`/api/browser/assistance/${managedConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'direct',
        assistanceId: managedWait.id,
        username: '13800001234',
        password: 'ColdStartPassword!1',
        saveToVault: true,
        policy: 'ask',
      }),
    });
    expect(directRes.status).toBe(200);
    const directRaw = await directRes.text();
    expect(directRaw).not.toContain('ColdStartPassword!1');
    expect(directRaw).not.toContain('13800001234');
    const directJson = JSON.parse(directRaw) as {
      ok: boolean;
      payload: { filledUsername: boolean; filledPassword: boolean; resumed: boolean; savedEntry?: { id: string; usernameHint: string } };
    };
    expect(directJson.payload).toMatchObject({
      filledUsername: true,
      filledPassword: true,
      resumed: true,
      savedEntry: { usernameHint: '138****1234' },
    });
    expect(fillCredentials).toHaveBeenLastCalledWith('https://kyfw.12306.cn', {
      username: '13800001234',
      password: 'ColdStartPassword!1',
    });
    expect(resumeBrowserAssistance).toHaveBeenCalledWith(
      managedConv.key,
      managedWait.id,
      expect.objectContaining({ resumeNote: expect.stringContaining('Vault') }),
    );
    expect(unpinSession).toHaveBeenCalledWith(managedConv.key);
    expect(statusUpdates).toContain(managedConv.key);
    const savedId = directJson.payload.savedEntry!.id;

    // 4b. Re-submitting same (origin, username) with saveToVault updates existing entry instead of duplicating.
    const updateDirectRes = await request(`/api/browser/assistance/${managedConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'direct',
        assistanceId: managedWait.id,
        username: '13800001234',
        password: 'UpdatedPassword!2',
        saveToVault: true,
      }),
    });
    expect(updateDirectRes.status).toBe(200);
    expect(browserVault.list('https://kyfw.12306.cn')).toHaveLength(1);
    expect(browserVault.resolveSecretForOrigin(savedId, 'https://kyfw.12306.cn').secret.password).toBe('UpdatedPassword!2');

    // 4c. Invalid TOTP secret is rejected BEFORE injecting credentials into the browser.
    fillCredentials.mockClear();
    const badTotpRes = await request(`/api/browser/assistance/${managedConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        mode: 'direct',
        assistanceId: managedWait.id,
        username: '13800001234',
        password: 'UpdatedPassword!2',
        totpSecret: '!!!not-base32!!!',
        saveToVault: true,
      }),
    });
    expect(badTotpRes.status).toBe(400);
    expect(fillCredentials).not.toHaveBeenCalled();

    // 5. Paired mobile device (without vault.manage & without browser takeover) can submit saved login & OTP.
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const phone = createDevice({
      displayName: 'Test iPhone',
      platform: 'ios',
      publicKeyJwk: publicKey.export({ format: 'jwk' }),
      scopes: ['sessions.read', 'agents.run'],
    });
    const { accessToken } = issueDeviceTokenPair(phone.id);
    const signed = (path: string, data?: object) => {
      const method = data ? 'POST' : 'GET';
      const body = data ? JSON.stringify(data) : undefined;
      return request(path, {
        method,
        body,
        headers: signedDeviceHeaders(privateKey, accessToken, path, method, body, data ? { 'Content-Type': 'application/json' } : {}),
      });
    };

    const mobileCtxRes = await signed(`/api/browser/assistance/${managedConv.key}/vault?assistanceId=${managedWait.id}`);
    expect(mobileCtxRes.status).toBe(200);
    const mobileCtxRaw = await mobileCtxRes.text();
    expect(mobileCtxRaw).not.toContain('13800001234');
    expect(mobileCtxRaw).not.toContain('ColdStartPassword!1');
    expect(JSON.parse(mobileCtxRaw).payload.entries).toHaveLength(1);

    resumeBrowserAssistance.mockClear();
    const savedLoginRes = await signed(`/api/browser/assistance/${managedConv.key}/vault-login`, {
      mode: 'saved',
      assistanceId: managedWait.id,
      credentialId: savedId,
    });
    expect(savedLoginRes.status).toBe(200);
    expect(resumeBrowserAssistance).toHaveBeenCalledTimes(1);

    // Direct SMS/email OTP code injection never echoes the code.
    resumeBrowserAssistance.mockClear();
    const otpRes = await signed(`/api/browser/assistance/${managedConv.key}/vault-otp`, {
      mode: 'code',
      assistanceId: managedWait.id,
      code: '492817',
    });
    expect(otpRes.status).toBe(200);
    const otpRaw = await otpRes.text();
    expect(otpRaw).not.toContain('492817');
    expect(JSON.parse(otpRaw).payload).toMatchObject({ filled: true, resumed: true });
    expect(fillTotpCode).toHaveBeenCalledWith('https://kyfw.12306.cn', '492817');
    expect(resumeBrowserAssistance).toHaveBeenCalledTimes(1);

    // Cross-origin drift blocks saved login with 409 VAULT_ORIGIN_MISMATCH.
    managedUrl = 'https://evil.example.test/login';
    const mismatchRes = await request(`/api/browser/assistance/${managedConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'saved', assistanceId: managedWait.id, credentialId: savedId }),
    });
    expect(mismatchRes.status).toBe(409);
    await expect(mismatchRes.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'VAULT_ORIGIN_MISMATCH' },
    });

    // 6. Chrome Extension assistance wait supports in-chat Vault login & OTP directly via `live_vault_fill`.
    const chromeWait = requireBrowserAssistance(chromeConv.key, 'run-c-1', 'tc-c-1', {
      browserTarget: 'chrome',
      browserSessionId: 'ext-sess-1',
      category: 'login',
      reason: '预订G32二等座需要先登录12306',
      url: 'https://kyfw.12306.cn/otn/leftTicket/init',
      title: '12306',
      formHints: { hasPasswordInput: true, hasOtpInput: false, hasQrLoginCue: true },
      extensionTab: { endpointId: 'chrome-ep-1', tabId: 42, origin: 'https://kyfw.12306.cn' },
    });

    const chromePreview = await request(`/api/browser/preview/${chromeConv.key}`, { headers });
    expect(chromePreview.status).toBe(200);
    await expect(chromePreview.json()).resolves.toMatchObject({
      available: true,
      mode: 'extension',
      status: 'needs_user',
      assistanceId: chromeWait.id,
      assistanceVaultAvailable: true,
    });

    resumeBrowserAssistance.mockClear();
    const chromeLoginRes = await request(`/api/browser/assistance/${chromeConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'saved', assistanceId: chromeWait.id, credentialId: savedId }),
    });
    expect(chromeLoginRes.status).toBe(200);
    await expect(chromeLoginRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { origin: 'https://kyfw.12306.cn', filledUsername: true, filledPassword: true, resumed: true },
    });
    expect(invokeExtension).toHaveBeenCalledWith(expect.objectContaining({
      endpointId: 'chrome-ep-1',
      toolName: BROWSER_CONTROL_ENDPOINT_TOOL_NAME,
      arguments: expect.objectContaining({
        input: expect.objectContaining({
          action: 'live_vault_fill',
          sessionId: 'ext-sess-1',
          tabId: 42,
          origin: 'https://kyfw.12306.cn',
          kind: 'credentials',
        }),
      }),
    }));
    expect(resumeBrowserAssistance).toHaveBeenCalledWith(
      chromeConv.key,
      chromeWait.id,
      expect.objectContaining({ resumeNote: expect.stringContaining('Vault') }),
    );

    // Chrome Extension OTP injection also supports legacy `receipt.data.vault` envelopes.
    resumeBrowserAssistance.mockClear();
    invokeExtension.mockResolvedValueOnce({
      content: [{ type: 'json', value: { ok: true, receipt: { data: { vault: { filled: true } } } } }],
    });
    const chromeOtpRes = await request(`/api/browser/assistance/${chromeConv.key}/vault-otp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'code', assistanceId: chromeWait.id, code: '654321' }),
    });
    expect(chromeOtpRes.status).toBe(200);
    await expect(chromeOtpRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { filled: true, resumed: true },
    });
    expect(resumeBrowserAssistance).toHaveBeenCalledTimes(1);

    // Chrome Extension BLOCKED_URL translates to 409 VAULT_ORIGIN_MISMATCH and records denied audit.
    invokeExtension.mockResolvedValueOnce({
      content: [{ type: 'json', value: { ok: false, error: { code: 'BLOCKED_URL', message: 'Origin changed' } } }],
    });
    const chromeMismatch = await request(`/api/browser/assistance/${chromeConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'saved', assistanceId: chromeWait.id, credentialId: savedId }),
    });
    expect(chromeMismatch.status).toBe(409);
    await expect(chromeMismatch.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'VAULT_ORIGIN_MISMATCH' },
    });
    expect(browserVault.listAudit(10).some((e) => e.action === 'denied' && e.conversationId === chromeConv.key)).toBe(true);

    // Chrome Extension transport timeout/disconnect returns 409 DRIVER_UNAVAILABLE (not 500).
    invokeExtension.mockRejectedValueOnce(new Error('Endpoint disconnected'));
    const chromeTimeout = await request(`/api/browser/assistance/${chromeConv.key}/vault-login`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ mode: 'saved', assistanceId: chromeWait.id, credentialId: savedId }),
    });
    expect(chromeTimeout.status).toBe(409);
    await expect(chromeTimeout.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'DRIVER_UNAVAILABLE' },
    });
  } finally {
    gateway.close();
    managedBrowserLive.close();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  }
});
