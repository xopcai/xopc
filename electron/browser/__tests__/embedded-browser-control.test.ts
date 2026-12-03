import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ views: [] as any[], profile: null as any }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Contents extends EventEmitter {
    url = 'https://app.example.com/dashboard';
    dead = false;
    loading = false;
    zoom = 1.5;
    mainFrame = {
      url: 'https://app.example.com/dashboard',
      executeJavaScriptInIsolatedWorld: vi.fn(async (_worldId: number, scripts: Array<{ code: string }>) => {
        const code = scripts[0]?.code ?? '';
        if (code.includes('"op":"observe"')) {
          return {
            url: this.url,
            title: 'Dashboard',
            viewport: { width: 1200, height: 800, scrollX: 0, scrollY: 0 },
            nodes: [
              { ref: 'e1', role: 'textbox', name: 'Search', value: '', states: [], bounds: { x: 20, y: 30, width: 200, height: 32 } },
              { ref: 'e2', role: 'button', name: 'Filter', states: [], bounds: { x: 240, y: 30, width: 80, height: 32 } },
              { ref: 'e3', role: 'button', name: '删除账户', states: ['submit'], bounds: { x: 340, y: 30, width: 100, height: 32 } },
            ],
            omittedNodeCount: 0,
            hasCrossOriginFrames: false,
            crossOriginFrameCount: 0,
            mainFrameBodyTextLength: 200,
          };
        }
        if (code.includes('"op":"inspect"')) {
          if (code.includes('"ref":"e1"')) {
            return { found: true, kind: 'textbox', sensitive: false, disabled: false, center: { x: 100, y: 40 }, role: 'textbox', name: 'Search', states: [] };
          }
          if (code.includes('"ref":"e2"')) {
            return { found: true, kind: 'button', sensitive: false, disabled: false, center: { x: 280, y: 46 }, role: 'button', name: 'Filter', states: [] };
          }
          if (code.includes('"ref":"e3"')) {
            return { found: true, kind: 'button', sensitive: false, disabled: false, center: { x: 390, y: 46 }, role: 'button', name: '删除账户', states: ['submit'] };
          }
          return { found: false, reason: 'not_found' };
        }
        if (code.includes('"op":"prepare_fill"')) return { ok: true, kind: 'input' };
        if (code.includes('"op":"scroll"')) return { ok: true };
        return { ok: true };
      }),
    };
    navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() };
    getURL() { return this.url; }
    getTitle() { return 'Dashboard'; }
    isLoading() { return this.loading; }
    isDestroyed() { return this.dead; }
    getZoomFactor() { return this.zoom; }
    setAudioMuted = vi.fn();
    setWindowOpenHandler = vi.fn();
    sendInputEvent = vi.fn();
    insertText = vi.fn(async () => {});
    reload = vi.fn();
    stop = vi.fn();
    focus = vi.fn();
    send = vi.fn();
    loadURL = vi.fn(async (url: string) => { this.url = url; });
    close() { this.dead = true; this.emit('destroyed'); }
  }
  class View {
    webContents = new Contents();
    setVisible = vi.fn();
    setBounds = vi.fn();
    setBackgroundColor = vi.fn();
    constructor(public options: any) { mocks.views.push(this); }
  }
  return {
    WebContentsView: View,
    BrowserWindow: {},
    dialog: { showMessageBoxSync: () => 0 },
    nativeTheme: { shouldUseDarkColors: false },
    shell: { openExternal: vi.fn(async () => {}) },
    session: { fromPartition: vi.fn(() => mocks.profile) },
  };
});
vi.mock('../../ipc/system-settings-ipc.js', () => ({ getElectronShellColorScheme: () => 'clay' }));

import { EmbeddedBrowserHost } from '../browser-host.js';
import { buildCompatibleBrowserUserAgent, EmbeddedBrowserProfileStore } from '../profile-store.js';
import { SiteSessionHandoffManager } from '../site-handoff.js';

let win: any;
let tempDir: string;

beforeEach(() => {
  mocks.views = [];
  tempDir = mkdtempSync(join(tmpdir(), 'xopc-embedded-browser-test-'));
  let ua = 'Mozilla/5.0 AppleWebKit/537.36 Chrome/134.0.0.0 Electron/35.0.0 xopc/1.0.0 Safari/537.36';
  mocks.profile = Object.assign(new EventEmitter(), {
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
    setDevicePermissionHandler: vi.fn(),
    getUserAgent: () => ua,
    setUserAgent: vi.fn((next: string) => { ua = next; }),
  });
  win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isVisible: () => true,
    isMinimized: () => false,
    getContentSize: () => [1200, 800],
    webContents: Object.assign(new EventEmitter(), {
      getZoomFactor: () => 1,
      getURL: () => 'http://localhost:5173/',
      isDestroyed: () => false,
      mainFrame: {},
      send: vi.fn(),
      focus: vi.fn(),
    }),
    contentView: { addChildView: vi.fn(), removeChildView: vi.fn() },
  });
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

describe('EmbeddedBrowserProfileStore & UA compatibility', () => {
  it('deterministically adopts existing legacy local partition on disk and strips Electron/xopc from UA', () => {
    const gatewayId = 'gw-stable-123';
    const legacySuffix = createHash('sha256').update(`${gatewayId}:gateway-owner`).digest('hex').slice(0, 24);
    const legacyPartitionName = `xopc-browser-${legacySuffix}`;
    mkdirSync(join(tempDir, 'Partitions', legacyPartitionName), { recursive: true });

    const store = new EmbeddedBrowserProfileStore(tempDir);
    const adopted = store.resolveForVerifiedGateway(gatewayId);
    expect(adopted.adoptedLegacy).toBe(true);
    expect(adopted.partition).toBe(`persist:${legacyPartitionName}`);

    const cleanUa = buildCompatibleBrowserUserAgent('Mozilla/5.0 Chrome/134.0.0.0 Electron/35.0.0 xopc/1.0.0 Safari/537.36');
    expect(cleanUa).not.toContain('Electron/');
    expect(cleanUa).not.toContain('xopc/');
    expect(cleanUa).toContain('Chrome/134.0.0.0');
  });
});

describe('EmbeddedBrowserHost Phase 1 execution, security, and lifecycle', () => {
  it('executes observe, native click (zoom-scaled), native insertText fill, blocks high-impact actions, and permits read-only scroll', async () => {
    const host = new EmbeddedBrowserHost(win, { userDataDir: tempDir, resolveVerifiedGatewayId: () => 'gw-1' });
    const tab = host.ensure({ workspaceTabId: 'tab-1', scope: 'conv-1', identity: 'ignored-renderer-id' });
    host.present(tab.id, { x: 0, y: 0, width: 600, height: 600 });
    expect(mocks.profile.setUserAgent).toHaveBeenCalled();

    // Read-only grant allows observe + scroll, denies click
    const readGrant = host.registerLocalGrant({
      grantId: 'grant-read',
      tabId: tab.id,
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      origin: 'https://app.example.com',
      mode: 'read',
      documentGeneration: 1,
    });
    const obsRead = await host.executeEmbeddedCommand({
      version: 1, grantId: readGrant.grantId, runId: 'run-1', conversationId: 'conv-1', epoch: 1, actionId: randomUUID(),
      input: { action: 'observe', visual: 'always' },
    });
    expect(obsRead.result.ok).toBe(true);
    const revision = obsRead.result.ok ? obsRead.result.receipt.observation!.revision : 0;

    const scrollRead = await host.executeEmbeddedCommand({
      version: 1, grantId: readGrant.grantId, runId: 'run-1', conversationId: 'conv-1', epoch: 1, actionId: randomUUID(),
      input: { action: 'scroll', revision, deltaY: 300 },
    });
    expect(scrollRead.result.ok).toBe(true);

    const deniedClick = await host.executeEmbeddedCommand({
      version: 1, grantId: readGrant.grantId, runId: 'run-1', conversationId: 'conv-1', epoch: 1, actionId: randomUUID(),
      input: { action: 'click', revision: revision + 1, ref: 'e2' },
    });
    expect(deniedClick.result.ok).toBe(false);
    expect(!deniedClick.result.ok && deniedClick.result.error.code).toBe('INVALID_INPUT');

    // Act grant dispatches native sendInputEvent + insertText and blocks destructive click with POLICY_REQUIRES_USER
    const actGrant = host.registerLocalGrant({
      grantId: 'grant-act',
      tabId: tab.id,
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      origin: 'https://app.example.com',
      mode: 'act',
      documentGeneration: 1,
    });
    const obsAct = await host.executeEmbeddedCommand({
      version: 1, grantId: actGrant.grantId, runId: 'run-2', conversationId: 'conv-1', epoch: 1, actionId: randomUUID(),
      input: { action: 'observe' },
    });
    expect(obsAct.result.ok).toBe(true);
    const actRev = obsAct.result.ok ? obsAct.result.receipt.observation!.revision : 0;

    const clickRes = await host.executeEmbeddedCommand({
      version: 1, grantId: actGrant.grantId, runId: 'run-2', conversationId: 'conv-1', epoch: 1, actionId: randomUUID(),
      input: { action: 'click', revision: actRev, ref: 'e2' },
    });
    expect(clickRes.result.ok).toBe(true);
    const wc = mocks.views[0].webContents;
    // Zoom factor 1.5 * center (280, 46) => (420, 69)
    expect(wc.sendInputEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'mouseDown', x: 420, y: 69 }));

    const fillRev = clickRes.result.ok ? clickRes.result.receipt.observation!.revision : 0;
    const fillRes = await host.executeEmbeddedCommand({
      version: 1, grantId: actGrant.grantId, runId: 'run-2', conversationId: 'conv-1', epoch: 1, actionId: randomUUID(),
      input: { action: 'fill', revision: fillRev, ref: 'e1', value: 'hello world' },
    });
    expect(fillRes.result.ok).toBe(true);
    expect(wc.insertText).toHaveBeenCalledWith('hello world');

    const highImpactRev = fillRes.result.ok ? fillRes.result.receipt.observation!.revision : 0;
    const blockedDelete = await host.executeEmbeddedCommand({
      version: 1, grantId: actGrant.grantId, runId: 'run-2', conversationId: 'conv-1', epoch: 1, actionId: randomUUID(),
      input: { action: 'click', revision: highImpactRev, ref: 'e3' },
    });
    expect(blockedDelete.result.ok).toBe(false);
    expect(!blockedDelete.result.ok && blockedDelete.result.error.code).toBe('POLICY_REQUIRES_USER');
  });

  it('allows OAuth popup during manual browsing, blocks popup/main-frame cross-origin under Agent, ignores subframe redirects, and keeps grant alive across OS window blur', () => {
    const host = new EmbeddedBrowserHost(win);
    const tab = host.ensure({ workspaceTabId: 'tab-1', scope: 'conv-1', identity: 'id-1' });
    host.present(tab.id, { x: 0, y: 0, width: 600, height: 600 });
    const wc = mocks.views[0].webContents;
    const openHandler = wc.setWindowOpenHandler.mock.calls[0][0];

    // Manual OAuth popup preserves window.opener in same partition
    const oauthResult = openHandler({ url: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=1', features: 'width=500,height=600' });
    expect(oauthResult.action).toBe('allow');
    expect(oauthResult.overrideBrowserWindowOptions.webPreferences.session).toBe(mocks.profile);

    // Activate grant
    host.registerLocalGrant({
      grantId: 'grant-live', tabId: tab.id, conversationId: 'conv-1', transcriptId: 'tr-1',
      origin: 'https://app.example.com', mode: 'act', documentGeneration: 1,
    });
    host.activateGrant('grant-live');

    // OS window blur must NOT pause or revoke the grant
    win.emit('blur');
    expect(host.getTabGrant(tab.id)?.status).toBe('active');

    // Subframe cross-origin redirect must NOT block or revoke main-frame grant
    const subEvent = { preventDefault: vi.fn() };
    wc.emit('will-redirect', subEvent, 'https://ads.thirdparty.com/pixel', false, false);
    expect(subEvent.preventDefault).not.toHaveBeenCalled();
    expect(host.getTabGrant(tab.id)?.status).toBe('active');

    // Main-frame cross-origin redirect under active Agent control IS blocked and enters cross_origin_blocked
    const mainEvent = { preventDefault: vi.fn() };
    wc.emit('will-redirect', mainEvent, 'https://other.example.org/login', false, true);
    expect(mainEvent.preventDefault).toHaveBeenCalled();
    expect(host.getTabGrant(tab.id)?.status).toBe('cross_origin_blocked');
    expect(host.getTabGrant(tab.id)?.blockedUrl).toBe('https://other.example.org/login');

    // Screen lock pauses active grants
    host.registerLocalGrant({
      grantId: 'grant-lock', tabId: tab.id, conversationId: 'conv-1', transcriptId: 'tr-1',
      origin: 'https://app.example.com', mode: 'act', documentGeneration: 1,
    });
    host.activateGrant('grant-lock');
    host.setScreenLocked(true);
    expect(host.getTabGrant(tab.id)?.status).toBe('paused');
  });
});

describe('Phase 2 · SiteSessionHandoffManager', () => {
  it('completes external confirmation -> loopback callback -> same-origin landing verification and handles account conflicts', async () => {
    let openedExternalUrl = '';
    let navigatedUrl = '';
    const pausedCalls: string[] = [];
    const states: string[] = [];
    let existingAccount: string | undefined;
    let dispatchCallback: ((rawUrl: string) => Promise<{ status: number; title: string; body: string }>) | undefined;

    const manager = new SiteSessionHandoffManager(
      {
        openExternalUrl: async (url) => { openedExternalUrl = url; },
        navigateTab: async (_tabId, url) => { navigatedUrl = url; },
        getTabUrl: () => 'https://portal.corp.example/home',
        getExistingAccountHint: async () => existingAccount,
        verifyLandedAccount: async (_tabId, origin, account) => ({ ok: navigatedUrl.startsWith(origin), verifiedAccount: account }),
        pauseTabControl: (_tabId, reason) => { pausedCalls.push(reason); },
        onStateChanged: (_tabId, state) => { if (state) states.push(state.status); },
        createCallbackEndpoint: async (onCallbackUrl) => {
          dispatchCallback = onCallbackUrl;
          return { callbackUrl: 'http://127.0.0.1:45123/handoff/callback', close: () => { dispatchCallback = undefined; } };
        },
      },
      [{
        id: 'corp-portal',
        label: 'Corp Portal',
        origins: ['https://portal.corp.example'],
        startUrlTemplate: '{origin}/auth/handoff?tx={transactionId}&nonce={nonce}&cb={callbackUrl}',
        redeemUrlTemplate: '{origin}/auth/redeem?token={token}&tx={transactionId}',
      }],
    );

    // 1. Happy path: external confirm completes first-party redeem
    const tx = await manager.start('tab-1');
    expect(tx.status).toBe('pending_external_confirm');
    expect(pausedCalls).toContain('session_handoff_started');

    const extUrl = new URL(openedExternalUrl);
    const cbUrl = new URL(extUrl.searchParams.get('cb')!);
    cbUrl.searchParams.set('transactionId', extUrl.searchParams.get('tx')!);
    cbUrl.searchParams.set('nonce', extUrl.searchParams.get('nonce')!);
    cbUrl.searchParams.set('token', 'one-time-token-1');
    cbUrl.searchParams.set('account', 'alice@corp.example');

    const res = await dispatchCallback!(cbUrl.href);
    expect(res.status).toBe(200);
    expect(manager.getState('tab-1')?.status).toBe('completed');
    expect(navigatedUrl).toContain('https://portal.corp.example/auth/redeem?token=one-time-token-1');
    expect(manager.getState('tab-1')?.verifiedAccount).toBe('alice@corp.example');

    // 2. Account conflict path: tab already signed in as alice, external confirms bob -> waits for confirmation
    existingAccount = 'alice@corp.example';
    const tx2 = await manager.start('tab-1');
    const extUrl2 = new URL(openedExternalUrl);
    const cbUrl2 = new URL(extUrl2.searchParams.get('cb')!);
    cbUrl2.searchParams.set('transactionId', tx2.transactionId);
    cbUrl2.searchParams.set('nonce', extUrl2.searchParams.get('nonce')!);
    cbUrl2.searchParams.set('token', 'one-time-token-2');
    cbUrl2.searchParams.set('account', 'bob@corp.example');

    await dispatchCallback!(cbUrl2.href);
    expect(manager.getState('tab-1')?.status).toBe('conflict');
    const switched = await manager.confirmAccountSwitch('tab-1', tx2.transactionId, true);
    expect(switched.status).toBe('completed');
    expect(switched.verifiedAccount).toBe('bob@corp.example');
    expect(states).toContain('conflict');
    manager.dispose();
  });
});
