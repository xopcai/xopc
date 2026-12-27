import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { serve } from '@hono/node-server';
import { expect, it, vi } from 'vitest';

import { browserAssistance, queueBrowserAssistance, requireBrowserAssistance } from '../../../../browser/assistance.js';
import type { BrowserInteractiveInput, ManagedBrowserFrame, ManagedBrowserLiveHandle } from '../../../../browser/drivers/browser-driver.js';
import { ManagedBrowserLiveRuntime } from '../../../../browser/managed-live-runtime.js';
import { ConfigSchema } from '../../../../config/schema.js';
import { InMemoryTranscriptRuntime } from '../../../../agent/embedded/transcript-runtime.js';
import { browserSubagentRegistry } from '../../../../browser/subagent-registry.js';
import { getSessionInputById, getSessionInputState } from '../../../../storage/sqlite/session-input-repository.js';
import { BrowserPreviewRuntime } from '../../../../realtime/browser-preview.js';
import { createDevice, issueDeviceTokenPair } from '../../../../storage/sqlite/device-access-repository.js';
import { signedDeviceHeaders } from '../../../security/__tests__/signed-device-headers.js';
import { createConversation } from '../../../../storage/sqlite/conversation-repository.js';
import { closeXopcDatabase, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../../storage/sqlite/connection.js';
import { createHonoApp } from '../../app.js';
import type { GatewayService } from '../../../service.js';
import { DEFAULT_BROWSER_EXTENSION_SCOPES, DEFAULT_MOBILE_SCOPES, hasGatewayScope, requiredGatewayScope } from '../../../security/gateway-scopes.js';

it('completes the managed browser live view, privacy-isolated takeover, input, and handback loop over authenticated Gateway HTTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'xopc-managed-browser-route-'));
  resetXopcDatabaseSingletonForTest();
  openXopcDatabase(join(dir, 'test.db'));
  const conversation = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'managed-live' });
  const auth = { mode: 'token' as const, token: 'managed-browser-test-token' };
  const config = ConfigSchema.parse({ browser: { enabled: true, driver: { kind: 'playwright', headless: true } } });

  let emitFrame: ((frame: ManagedBrowserFrame) => void) | undefined;
  let currentViewport = { width: 390, height: 844, dpr: 2, preset: 'mobile' as 'mobile' | 'desktop', version: 1 };
  const inputs: BrowserInteractiveInput[] = [];
  const invalidateRefs = vi.fn();
  const resumeBrowserAssistance = vi.fn();
  const abortRun = vi.fn();
  const handle: ManagedBrowserLiveHandle = {
    sessionId: 'pw-session-1',
    getViewport: () => currentViewport,
    getUrl: () => 'https://portal.example.test/login',
    getTitle: async () => 'Portal Login',
    startScreencast: async (onFrame) => {
      emitFrame = onFrame;
      onFrame({ bytes: Uint8Array.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]), width: currentViewport.width, height: currentViewport.height, timestamp: Date.now() });
      return async () => {};
    },
    setViewportPreset: async (preset) => {
      currentViewport = preset === 'desktop'
        ? { width: 1280, height: 720, dpr: 1, preset: 'desktop', version: currentViewport.version + 1 }
        : { width: 390, height: 844, dpr: 2, preset: 'mobile', version: currentViewport.version + 1 };
      return currentViewport;
    },
    dispatchInput: async (input) => { inputs.push(input); },
    invalidateRefs,
  };

  let runActive = true;
  const managedBrowserLive = new ManagedBrowserLiveRuntime({
    isRunActive: () => runActive,
    waitForIdle: async () => {},
    pinSession: () => {},
    unpinSession: () => {},
    resumeBrowserAssistance,
    abortRun,
  });
  managedBrowserLive.setSource(conversation.key, {
    browserSessionId: 'pw-session-1',
    handle,
    url: 'https://portal.example.test/login',
    title: 'Portal Login',
  });
  const chromeId = 'a'.repeat(32);
  const keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const chrome = createDevice({
    platform: 'chrome', extensionId: chromeId, displayName: 'Fixture Chrome',
    publicKeyJwk: keys.publicKey.export({ format: 'jwk' }), scopes: [...DEFAULT_BROWSER_EXTENSION_SCOPES],
  });
  const otherChrome = createDevice({
    platform: 'chrome', extensionId: chromeId, displayName: 'Other Chrome',
    publicKeyJwk: keys.publicKey.export({ format: 'jwk' }), scopes: [...DEFAULT_BROWSER_EXTENSION_SCOPES],
  });
  const extensionConversation = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'extension-wait' });
  browserSubagentRegistry.save({
    resumeId: 'chrome-child', parentConversationId: extensionConversation.key, workspace: dir, browserTarget: 'chrome',
    transcriptRuntime: new InMemoryTranscriptRuntime({ runtimeId: 'chrome-child', cwd: dir }),
  });
  const extensionWait = requireBrowserAssistance(extensionConversation.key, 'chrome-run', 'chrome-call', {
    resumeId: 'chrome-child', browserTarget: 'chrome',
    browserSessionId: 'chrome-session', reason: 'Finish fixture login',
    url: 'https://portal.example.test/login?code=fixture-secret', title: 'Fixture',
    extensionTab: { endpointId: 'chrome-endpoint', tabId: 17, origin: 'https://portal.example.test' },
  });
  const chromePreview = createConversation({ agentId: 'main', channel: 'webchat', chatId: 'extension-preview' });
  const browserPreviews = new BrowserPreviewRuntime(() => 'chrome-run');
  const chromeTarget = {
    conversationId: chromePreview.key, runId: 'chrome-run', endpointId: 'chrome-endpoint',
    browserSessionId: 'chrome-session', tabId: 17, origin: 'https://portal.example.test',
  };
  browserPreviews.register({
    source: { endpointId: chromeTarget.endpointId, isCurrent: () => true }, isActive: () => true, send: vi.fn(),
  });
  browserPreviews.setTarget({ ...chromeTarget, documentId: 'first-document' });
  const service = {
    get currentConfig() { return config; },
    getResolvedAuth: () => auth,
    getEffectiveListenPort: () => 18790,
    browserPreviews,
    managedBrowserLive,
    endpointTools: { registry: { get: (id: string) => id === 'chrome-endpoint'
      ? { kind: 'browser', principalId: chrome.id, displayName: 'Fixture Chrome' } : undefined } },
    resumeBrowserAssistance: queueBrowserAssistance,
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
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };

    // Unauthenticated access is rejected.
    expect((await fetch(`${base}/api/browser/managed/${conversation.key}/frame`)).status).toBe(401);

    const chromePreviewUrl = `${base}/api/browser/preview/${chromePreview.key}`;
    const chromeStatus = await (await fetch(chromePreviewUrl, { headers })).json();
    expect(chromeStatus).toMatchObject({ mode: 'extension', previewTargetId: expect.any(String), privacyPaused: false });
    browserPreviews.setTarget({ ...chromeTarget, documentId: 'login-document' });
    const chromeLogin = await (await fetch(chromePreviewUrl, { headers })).json();
    expect(chromeLogin).toMatchObject({ mode: 'extension', privacyPaused: false, url: chromeTarget.origin });
    expect(chromeLogin.previewTargetId).not.toBe(chromeStatus.previewTargetId);
    expect(chromeLogin).not.toHaveProperty('documentId');

    const chromeWaitStatus = await fetch(`${base}/api/browser/preview/${extensionConversation.key}`, { headers });
    await expect(chromeWaitStatus.json()).resolves.toMatchObject({
      status: 'needs_user', runId: extensionWait.originRunId, assistanceId: extensionWait.id,
    });

    const loginThumbnail = await fetch(`${base}/api/browser/managed/${conversation.key}/frame?thumbnail=1&clientId=phone-1`, { headers });
    expect(loginThumbnail.status).toBe(200);
    expect(loginThumbnail.headers.get('content-type')).toBe('image/jpeg');
    await loginThumbnail.arrayBuffer();
    const wait = requireBrowserAssistance(conversation.key, 'run-1', 'tc-1', {
      browserSessionId: 'pw-session-1',
      category: 'login',
      reason: 'Please complete login and CAPTCHA',
      url: 'https://portal.example.test/login',
      title: 'Portal Login',
    });
    runActive = false;

    // Status exposes managed interactive preview even while run is suspended in needs_user.
    const previewRes = await fetch(`${base}/api/browser/preview/${conversation.key}?clientId=phone-1`, { headers });
    expect(previewRes.status).toBe(200);
    await expect(previewRes.json()).resolves.toMatchObject({
      available: true,
      mode: 'managed',
      interactive: true,
      status: 'needs_user',
      assistanceId: wait.id,
      assistanceCategory: 'login',
      reason: 'Please complete login and CAPTCHA',
    });

    const staleTakeover = await fetch(`${base}/api/browser/managed/${conversation.key}/takeover`, {
      method: 'POST', headers,
      body: JSON.stringify({ clientId: 'phone-1', browserSessionId: 'previous-session', assistanceId: wait.id }),
    });
    expect(staleTakeover.status).toBe(409);

    // Viewer receives initial JPEG frame immediately.
    const frameRes = await fetch(`${base}/api/browser/managed/${conversation.key}/frame?after=0&clientId=phone-1`, { headers });
    expect(frameRes.status).toBe(200);
    expect(frameRes.headers.get('content-type')).toBe('image/jpeg');
    expect(frameRes.headers.get('x-xopc-preview-frame')).toBe('1');

    // Phone takes over -> PC viewer is privacy-paused (423) and cannot steal control (409).
    const takeoverRes = await fetch(`${base}/api/browser/managed/${conversation.key}/takeover`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', browserSessionId: 'pw-session-1', assistanceId: wait.id }),
    });
    expect(takeoverRes.status).toBe(200);
    const { payload: taken } = await takeoverRes.json() as { payload: { controlEpoch: number; ownControl: boolean } };
    expect(taken).toMatchObject({ ownControl: true, controlEpoch: 1 });

    const otherPreview = await fetch(`${base}/api/browser/preview/${conversation.key}?clientId=pc-2`, { headers });
    await expect(otherPreview.json()).resolves.toMatchObject({ privacyPaused: true, url: '', title: '' });
    const pcFrame = await fetch(`${base}/api/browser/managed/${conversation.key}/frame?after=0&clientId=pc-2`, { headers });
    expect(pcFrame.status).toBe(423);
    const pcTakeover = await fetch(`${base}/api/browser/managed/${conversation.key}/takeover`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'pc-2' }),
    });
    expect(pcTakeover.status).toBe(409);

    // Phone sends touch click + slider drag + login text.
    expect((await fetch(`${base}/api/browser/managed/${conversation.key}/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', epoch: 1, seq: 1, event: { kind: 'pointer', phase: 'click', x: 0.4, y: 0.3, inputMode: 'touch' } }),
    })).status).toBe(204);
    expect((await fetch(`${base}/api/browser/managed/${conversation.key}/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', epoch: 1, seq: 2, event: { kind: 'pointer', phase: 'down', x: 0.2, y: 0.5, inputMode: 'touch' } }),
    })).status).toBe(204);
    expect((await fetch(`${base}/api/browser/managed/${conversation.key}/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', epoch: 1, seq: 3, event: { kind: 'pointer', phase: 'move', x: 0.7, y: 0.5, inputMode: 'touch' } }),
    })).status).toBe(204);
    expect((await fetch(`${base}/api/browser/managed/${conversation.key}/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', epoch: 1, seq: 4, event: { kind: 'pointer', phase: 'up', x: 0.7, y: 0.5, inputMode: 'touch' } }),
    })).status).toBe(204);
    expect((await fetch(`${base}/api/browser/managed/${conversation.key}/input`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', epoch: 1, seq: 5, event: { kind: 'text', text: 'alice@example.test' } }),
    })).status).toBe(204);
    expect(inputs).toHaveLength(5);

    // Phone switches viewport dynamically from mobile to desktop without losing session.
    const vpRes = await fetch(`${base}/api/browser/managed/${conversation.key}/viewport`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', preset: 'desktop', epoch: 1 }),
    });
    expect(vpRes.status).toBe(200);
    await expect(vpRes.json()).resolves.toMatchObject({
      ok: true,
      payload: { viewport: { width: 1280, height: 720, preset: 'desktop', version: 2 } },
    });

    // Emit next frame and confirm controlling phone still receives live frames.
    emitFrame?.({ bytes: Uint8Array.from([0xff, 0xd8, 3, 4, 0xff, 0xd9]), width: 1280, height: 720, timestamp: Date.now() });
    const phoneFrame = await fetch(`${base}/api/browser/managed/${conversation.key}/frame?after=1&clientId=phone-1`, { headers });
    expect(phoneFrame.status).toBe(200);
    expect(Number(phoneFrame.headers.get('x-xopc-preview-frame'))).toBeGreaterThan(1);
    expect([...new Uint8Array(await phoneFrame.arrayBuffer())]).toEqual([0xff, 0xd8, 3, 4, 0xff, 0xd9]);

    // Handback invalidates DOM refs and triggers Agent continuation.
    const handbackRes = await fetch(`${base}/api/browser/managed/${conversation.key}/handback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', epoch: 1, browserSessionId: 'pw-session-1', assistanceId: wait.id }),
    });
    expect(handbackRes.status).toBe(200);
    expect(invalidateRefs).toHaveBeenCalledOnce();
    expect(resumeBrowserAssistance).toHaveBeenCalledWith(conversation.key, wait.id);
    expect(browserAssistance(conversation.key)?.id).toBe(wait.id);

    // Direct handback from needs_user (e.g. QR login scanned without taking interactive control) resumes cleanly.
    const qrWait = requireBrowserAssistance(conversation.key, 'run-2', 'tc-2', {
      browserSessionId: 'pw-session-1',
      category: 'login',
      reason: 'Scan QR code to sign in',
      url: 'https://kyfw.12306.cn/otn/resources/login.html',
      title: '12306 Login',
    });
    const staleReturn = await fetch(`${base}/api/browser/managed/${conversation.key}/handback`, {
      method: 'POST', headers,
      body: JSON.stringify({ clientId: 'phone-1', epoch: 1, browserSessionId: 'pw-session-1', assistanceId: qrWait.id }),
    });
    expect(staleReturn.status).toBe(409);
    expect(resumeBrowserAssistance).not.toHaveBeenCalledWith(conversation.key, qrWait.id);
    const directResumeRes = await fetch(`${base}/api/browser/managed/${conversation.key}/handback`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ clientId: 'phone-1', browserSessionId: 'pw-session-1', assistanceId: qrWait.id }),
    });
    expect(directResumeRes.status).toBe(200);
    expect(resumeBrowserAssistance).toHaveBeenCalledWith(conversation.key, qrWait.id);

    const chromePath = `/api/browser/extension/${extensionConversation.key}`;
    const credential = issueDeviceTokenPair(chrome.id).accessToken;
    const otherCredential = issueDeviceTokenPair(otherChrome.id).accessToken;
    const requestChrome = (suffix: string, method: string, payload?: object, authToken = credential) => {
      const path = `${chromePath}/${suffix}`;
      const body = payload ? JSON.stringify(payload) : undefined;
      return fetch(base + path, {
        method, body,
        headers: signedDeviceHeaders(keys.privateKey, authToken, path, method, body ?? '', {
          Origin: `chrome-extension://${chromeId}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        }),
      });
    };
    const target = { waitId: extensionWait.id, tabId: 17, origin: 'https://portal.example.test' };
    expect((await fetch(base + chromePath + '/assistance')).status).toBe(401);
    await expect((await requestChrome('assistance', 'GET')).json()).resolves.toEqual({ payload: target });
    await expect((await requestChrome('assistance', 'GET', undefined, otherCredential)).json()).resolves.toEqual({ payload: null });
    expect((await requestChrome('handback', 'POST', { ...target, tabId: 18 })).status).toBe(409);
    expect((await requestChrome('handback', 'POST', { ...target, origin: 'https://other.example.test' })).status).toBe(409);
    expect((await requestChrome('handback', 'POST', target)).status).toBe(200);
    const queuedInputId = browserAssistance(extensionConversation.key)?.queuedInputId;
    expect(queuedInputId).toBeTruthy();
    const continuationRow = getSessionInputById(extensionConversation.key, queuedInputId!)!;
    expect(continuationRow.kind).toBe('browser_resume');
    expect(getSessionInputState(extensionConversation.key).inputs).toEqual([]);
    const continuation = continuationRow.content;
    expect(continuation).toContain('resumeId="chrome-child"');
    expect(continuation).toContain('browserTarget: "chrome"');
    expect((await requestChrome('handback', 'POST', target)).status).toBe(200);
    expect(browserAssistance(extensionConversation.key)?.queuedInputId).toBe(queuedInputId);
  } finally {
    browserSubagentRegistry.delete('chrome-child');
    managedBrowserLive.close();
    gateway.close();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('grants paired mobile clients access to every managed browser takeover endpoint', () => {
  const routes: Array<[string, string]> = [
    ['GET', '/api/browser/managed/conv-1/frame'],
    ['POST', '/api/browser/managed/conv-1/takeover'],
    ['POST', '/api/browser/managed/conv-1/heartbeat'],
    ['POST', '/api/browser/managed/conv-1/pause-grace'],
    ['POST', '/api/browser/managed/conv-1/recover-assistance'],
    ['POST', '/api/browser/managed/conv-1/release'],
    ['POST', '/api/browser/managed/conv-1/handback'],
    ['POST', '/api/browser/managed/conv-1/input'],
    ['POST', '/api/browser/managed/conv-1/viewport'],
    ['POST', '/api/browser/managed/conv-1/stop'],
    ['GET', '/api/browser/vault'],
    ['POST', '/api/browser/managed/conv-1/vault-fill'],
    ['POST', '/api/browser/managed/conv-1/vault-totp'],
  ];
  for (const [method, path] of routes) {
    const scope = requiredGatewayScope(method, path);
    expect(scope).toBeDefined();
    expect(hasGatewayScope(DEFAULT_MOBILE_SCOPES, scope!)).toBe(true);
  }
});
