import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ views: [] as any[], response: 0, profile: null as any }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class Contents extends EventEmitter {
    url = ''; dead = false; guard = false;
    mainFrame = { url: 'http://localhost:5173/' };
    navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: vi.fn(), goForward: vi.fn() };
    getURL() { return this.url; } getTitle() { return 'Page'; } isLoading() { return false; } isDestroyed() { return this.dead; } isFocused() { return this.focused; }
    focused = false;
    setAudioMuted = vi.fn(); setWindowOpenHandler = vi.fn(); reload = vi.fn(); stop = vi.fn(); focus = vi.fn(); send = vi.fn();
    loadURL = vi.fn(async (url: string) => { this.url = url; });
    close() {
      if (this.guard) { let leave = false; this.emit('will-prevent-unload', { preventDefault: () => { leave = true; } }); if (!leave) return; }
      this.dead = true; this.emit('destroyed');
    }
  }
  class View {
    webContents = new Contents(); setVisible = vi.fn(); setBounds = vi.fn(); setBackgroundColor = vi.fn();
    constructor(public options: any) { mocks.views.push(this); }
  }
  return {
    WebContentsView: View,
    BrowserWindow: {},
    dialog: { showMessageBoxSync: () => mocks.response },
    nativeTheme: { shouldUseDarkColors: false },
    session: { fromPartition: vi.fn(() => mocks.profile) },
  };
});
vi.mock('../../ipc/system-settings-ipc.js', () => ({ getElectronShellColorScheme: () => 'clay' }));
import { getShellWindowBackground } from '../../generated/shell-tokens.js';
import { EmbeddedBrowserHost, registerBrowserIpc } from '../browser-host';
import { browserHttpUrl, clipBrowserBounds, resolveBrowserInput } from '../url-policy';

let win: any;
beforeEach(() => {
  mocks.views = []; mocks.response = 0;
  mocks.profile = Object.assign(new EventEmitter(), { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn(), setDevicePermissionHandler: vi.fn() });
  win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, getContentSize: () => [1000, 800], webContents: Object.assign(new EventEmitter(), { getZoomFactor: () => 1, getURL: () => 'http://localhost:5173/', isDestroyed: () => false, mainFrame: {}, send: vi.fn(), focus: vi.fn() }), contentView: { addChildView: vi.fn(), removeChildView: vi.fn() } });
});
const owner = (workspaceTabId = 'tab') => ({ workspaceTabId, scope: 'parent', identity: 'gateway:public-principal' });
describe('native browser host', () => {
  it('creates an isolated guest without any application preload and reuses only its exact tab', () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner()), same = host.ensure(owner()), b = host.ensure(owner('other'));
    expect(same.id).toBe(a.id); expect(b.id).not.toBe(a.id);
    expect(mocks.views[0].options.webPreferences).toMatchObject({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, webviewTag: false });
    expect(mocks.views[0].options.webPreferences.preload).toBeUndefined();
    expect(mocks.views[0].setBackgroundColor).toHaveBeenCalledWith(getShellWindowBackground('clay', false));
  });
  it('migrates a new-chat tab to its materialized conversation without recreating its native history', () => {
    const host = new EmbeddedBrowserHost(win);
    const a = host.ensure({ ...owner(), scope: 'new' });
    host.navigate(a.id, 'https://example.com/');
    const b = host.ensure(owner());
    expect(b.id).toBe(a.id); expect(b.scope).toBe('parent');
    expect(mocks.views).toHaveLength(1);
    expect(mocks.views[0].webContents.dead).toBe(false);
  });
  it('clips guest bounds, detaches on hide, and preserves its contents', () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner());
    host.present(a.id, { x: 700, y: 60, width: 500, height: 900 });
    expect(mocks.views[0].setBounds).toHaveBeenLastCalledWith({ x: 700, y: 60, width: 300, height: 740 });
    const countAfterFirst = mocks.views[0].setBounds.mock.calls.length;
    host.present(a.id, { x: 700, y: 60, width: 500, height: 900 });
    expect(mocks.views[0].setBounds).toHaveBeenCalledTimes(countAfterFirst);
    host.present(a.id, null); expect(mocks.views[0].webContents.dead).toBe(false); expect(win.contentView.removeChildView).toHaveBeenCalled();
  });
  it('converts renderer CSS bounds to native DIP at application zoom', () => {
    win.webContents.getZoomFactor = () => 1.5;
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner());
    host.present(a.id, { x: 100, y: 60, width: 300, height: 200 });
    expect(mocks.views[0].setBounds).toHaveBeenLastCalledWith({ x: 150, y: 90, width: 450, height: 300 });
  });
  it('does not let an inactive tab hide the active tab', () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner()), b = host.ensure(owner('b'));
    host.present(a.id, { x: 10, y: 10, width: 300, height: 300 }); host.present(b.id, null);
    expect(win.contentView.removeChildView).not.toHaveBeenCalled();
  });
  it('respects beforeunload cancellation and then removes the native view on confirmed close', async () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner()); mocks.views[0].webContents.guard = true;
    host.present(a.id, { x: 0, y: 0, width: 300, height: 300 });
    expect(await host.close(a.id)).toBe(false); expect(mocks.views[0].webContents.dead).toBe(false);
    mocks.response = 1; expect(await host.close(a.id)).toBe(true); expect(win.contentView.removeChildView).toHaveBeenCalled();
    expect(() => host.command(a.id, 'reload')).toThrow('unavailable');
  });
  it('releases a view even when Electron clears its webContents getter before destroyed', async () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner());
    const wc = mocks.views[0].webContents;
    wc.close = () => { mocks.views[0].webContents = undefined; wc.dead = true; wc.emit('destroyed'); };
    host.present(a.id, { x: 0, y: 0, width: 300, height: 300 });
    expect(await host.close(a.id)).toBe(true);
    expect(() => host.present(a.id, null)).not.toThrow();
    expect(win.contentView.removeChildView).toHaveBeenCalled();
  });
  it('denies script URLs and external protocol popups while permitting HTTP new tabs', () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner());
    expect(() => host.navigate(a.id, 'javascript:alert(1)')).toThrow();
    const handle = mocks.views[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(handle({ url: 'file:///etc/passwd' })).toEqual({ action: 'deny' });
    handle({ url: 'https://example.com/?x=1#fragment' });
    expect(win.webContents.send).toHaveBeenCalledWith('browser:event', expect.objectContaining({ kind: 'popup', url: 'https://example.com/?x=1#fragment', scope: 'parent' }));
  });
  it('destroys old guests on identity change and host document reload', () => {
    const host = new EmbeddedBrowserHost(win); host.ensure(owner()); host.ensure({ ...owner('b'), identity: 'another-owner' });
    expect(mocks.views[0].webContents.dead).toBe(true);
    win.webContents.emit('did-start-navigation', {}, 'http://localhost:5173/', false, true);
    expect(mocks.views[1].webContents.dead).toBe(true);
    expect(mocks.profile.listenerCount('will-download')).toBe(0);
    expect(mocks.profile.setPermissionRequestHandler).toHaveBeenLastCalledWith(null);
  });
  it('forwards Cmd/Ctrl+W from a focused guest view to menu:close-active and reports focus state', () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner());
    host.present(a.id, { x: 0, y: 0, width: 300, height: 300 });
    expect(host.hasFocusedTab()).toBe(false);
    mocks.views[0].webContents.focused = true;
    expect(host.hasFocusedTab()).toBe(true);
    const preventDefault = vi.fn();
    mocks.views[0].webContents.emit('before-input-event', { preventDefault }, {
      type: 'keyDown',
      key: 'w',
      meta: true,
      control: false,
      shift: false,
      alt: false,
    });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(win.webContents.focus).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).toHaveBeenCalledWith('menu:close-active', { embeddedBrowserFocused: true });
  });
  it('routes history navigation to a focused editable guest tab and blocks it while read-only', () => {
    const host = new EmbeddedBrowserHost(win), a = host.ensure(owner());
    host.present(a.id, { x: 0, y: 0, width: 300, height: 300 });
    const history = mocks.views[0].webContents.navigationHistory;
    history.canGoBack = () => true;
    history.canGoForward = () => true;

    expect(host.navigateFocusedTab('back')).toBe(false);
    expect(history.goBack).not.toHaveBeenCalled();

    mocks.views[0].webContents.focused = true;
    expect(host.navigateFocusedTab('back')).toBe(true);
    expect(host.navigateFocusedTab('forward')).toBe(true);
    expect(history.goBack).toHaveBeenCalledTimes(1);
    expect(history.goForward).toHaveBeenCalledTimes(1);

    host.present(a.id, { x: 0, y: 0, width: 300, height: 300 }, { readOnly: true });
    expect(host.navigateFocusedTab('back')).toBe(true);
    expect(history.goBack).toHaveBeenCalledTimes(1);
  });
  it('rejects a guest or iframe even when it navigates to a loopback URL', () => {
    const handlers = new Map(); registerBrowserIpc({ handle: (name: string, fn: any) => handlers.set(name, fn) } as any, () => win);
    const guest = { getURL: () => 'http://localhost:5173/' };
    expect(() => handlers.get('browser:ensure')({ sender: guest, senderFrame: { url: 'http://localhost:5173/' } }, owner())).toThrow('main application frame');
    expect(() => handlers.get('browser:ensure')({ sender: win.webContents, senderFrame: {} }, owner())).toThrow('main application frame');
  });
});
describe('address policy', () => {
  it.each(['javascript:alert(1)', 'file:///tmp/test', 'data:text/html,test', 'https://user:password@example.com'])('rejects %s', input => expect(() => resolveBrowserInput(input)).toThrow());
  it('preserves full query/hash and handles localhost without search', () => {
    expect(resolveBrowserInput('localhost:3000/path?q=1#hash')).toBe('http://localhost:3000/path?q=1#hash');
    expect(resolveBrowserInput('example.com/path?q=1#hash')).toBe('https://example.com/path?q=1#hash');
    expect(resolveBrowserInput('a plain search')).toBeNull();
    expect(resolveBrowserInput('a plain search', 'bing')).toBe('https://www.bing.com/search?q=a%20plain%20search');
  });
  it('rejects non-finite bounds and invalid URL types', () => {
    expect(() => clipBrowserBounds({ x: NaN, y: 0, width: 1, height: 1 }, 100, 100)).toThrow();
    expect(() => browserHttpUrl(undefined as any)).toThrow();
  });
});

describe('Sec-CH-UA header sanitization', () => {
  it('rewrites Electron client hints to standard Chrome brands while preserving other headers', async () => {
    const { buildCompatibleBrowserUserAgent, sanitizeSecChUaHeaders } = await import('../profile-store.js');
    const ua = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) xopc/0.0.587 Chrome/136.0.7103.48 Electron/36.1.0 Safari/537.36';
    const compat = buildCompatibleBrowserUserAgent(ua);
    expect(compat).not.toMatch(/Electron|xopc/i);

    const sanitized = sanitizeSecChUaHeaders(
      {
        'User-Agent': ua,
        'Sec-CH-UA': '"Electron";v="36", "Chromium";v="136"',
        'Sec-CH-UA-Full-Version-List': '"Electron";v="36.1.0", "Chromium";v="136.0.7103.48"',
        Accept: 'text/html',
      },
      compat,
    );

    expect(sanitized['User-Agent']).not.toMatch(/Electron|xopc/i);
    expect(sanitized['Sec-CH-UA']).toBe('"Chromium";v="136", "Google Chrome";v="136", "Not-A.Brand";v="99"');
    expect(sanitized['Sec-CH-UA-Full-Version-List']).toBe(
      '"Chromium";v="136.0.7103.48", "Google Chrome";v="136.0.7103.48", "Not-A.Brand";v="99.0.0.0"',
    );
    expect(sanitized.Accept).toBe('text/html');
  });
});

describe('readOnly in-page floating dock hit-test', () => {
  it('emits overlay-takeover and overlay-stop when clicking the bottom-center dock while readOnly', async () => {
    const host = new EmbeddedBrowserHost(win);
    const created = await host.executeManagedCommand({
      version: 1,
      op: 'createSession',
      sessionId: 'sess-stop',
      conversationId: 'conv-stop',
    });
    expect(created.ok).toBe(true);
    const view = mocks.views.at(-1);
    const tabId = (host as unknown as { managedSessions: Map<string, { activeTabId: string }> }).managedSessions.get('sess-stop')!.activeTabId;
    host.present(tabId, { x: 0, y: 0, width: 600, height: 800 }, { readOnly: true });
    await host.executeManagedCommand({
      version: 1,
      op: 'setStatus',
      sessionId: 'sess-stop',
      status: 'thinking',
      label: 'Thinking...',
    });

    const preventOutside = vi.fn();
    view.webContents.emit('before-mouse-event', { preventDefault: preventOutside }, { type: 'mouseDown', x: 100, y: 100 });
    expect(preventOutside).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).not.toHaveBeenCalledWith('browser:event', expect.objectContaining({ kind: 'overlay-stop' }));
    expect(win.webContents.send).not.toHaveBeenCalledWith('browser:event', expect.objectContaining({ kind: 'overlay-takeover' }));

    const preventTakeover = vi.fn();
    view.webContents.emit('before-mouse-event', { preventDefault: preventTakeover }, { type: 'mouseDown', x: 318, y: 765 });
    expect(preventTakeover).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).toHaveBeenCalledWith(
      'browser:event',
      expect.objectContaining({ kind: 'overlay-takeover', sessionId: 'sess-stop', conversationId: 'conv-stop' }),
    );

    const preventStop = vi.fn();
    view.webContents.emit('before-mouse-event', { preventDefault: preventStop }, { type: 'mouseDown', x: 382, y: 765 });
    expect(preventStop).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).toHaveBeenCalledWith(
      'browser:event',
      expect.objectContaining({ kind: 'overlay-stop', sessionId: 'sess-stop', conversationId: 'conv-stop' }),
    );
  });

  it('focuses native WebContents immediately when transitioning from readOnly to interactive takeover with unchanged bounds', async () => {
    const host = new EmbeddedBrowserHost(win);
    await host.executeManagedCommand({
      version: 1,
      op: 'createSession',
      sessionId: 'sess-focus',
      conversationId: 'conv-focus',
    });
    const view = mocks.views.at(-1);
    view.webContents.focus = vi.fn();
    const tabId = (host as unknown as { managedSessions: Map<string, { activeTabId: string }> }).managedSessions.get('sess-focus')!.activeTabId;
    host.present(tabId, { x: 0, y: 0, width: 600, height: 800 }, { readOnly: true });
    expect(view.webContents.focus).not.toHaveBeenCalled();

    // Same bounds, readOnly flips to false (user clicked Take control) -> must focus WebContents immediately.
    host.present(tabId, { x: 0, y: 0, width: 600, height: 800 }, { readOnly: false });
    expect(view.webContents.focus).toHaveBeenCalledOnce();
  });
});

describe('embedded browser network & performance fixes', () => {
  it('resolves Electron proxy configs cleanly for custom, direct, env, and default system modes', async () => {
    const { resolveElectronProxyConfig } = await import('../profile-store.js');
    expect(resolveElectronProxyConfig(undefined, {})).toEqual({ mode: 'system' });
    expect(resolveElectronProxyConfig({ mode: 'direct', url: '', noProxy: '' }, { HTTPS_PROXY: 'http://127.0.0.1:7897' }))
      .toEqual({ mode: 'direct' });
    expect(resolveElectronProxyConfig({ mode: 'custom', url: 'http://127.0.0.1:7897', noProxy: '.corp.local' }, {}))
      .toEqual({
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7897',
        proxyBypassRules: '<local>;localhost;127.0.0.1;[::1];.corp.local',
      });
    expect(resolveElectronProxyConfig({ mode: 'environment' }, { HTTPS_PROXY: 'http://127.0.0.1:7890/', NO_PROXY: 'example.internal' }))
      .toEqual({
        mode: 'fixed_servers',
        proxyRules: 'http://127.0.0.1:7890',
        proxyBypassRules: '<local>;localhost;127.0.0.1;[::1];example.internal',
      });
  });

  it('uses zero-copy fast path in createSecChUaHeaderSanitizer when headers are already clean', async () => {
    const { createSecChUaHeaderSanitizer } = await import('../profile-store.js');
    const cleanUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.7103.48 Safari/537.36';
    const sanitize = createSecChUaHeaderSanitizer(cleanUa);
    expect(sanitize({ 'User-Agent': cleanUa, Accept: 'text/html' })).toBeNull();
    const rewritten = sanitize({
      'User-Agent': cleanUa,
      'Sec-CH-UA': '"Electron";v="36", "Chromium";v="136"',
    });
    expect(rewritten?.['Sec-CH-UA']).toBe('"Chromium";v="136", "Google Chrome";v="136", "Not-A.Brand";v="99"');
  });

  it('rejects third-party subresource certificate errors without hiding the main document', () => {
    const host = new EmbeddedBrowserHost(win);
    const tab = host.ensure(owner());
    host.navigate(tab.id, 'https://app.example.com/dashboard');
    const wc = mocks.views[0].webContents;
    const cbSub = vi.fn();
    wc.emit('certificate-error', { preventDefault: vi.fn() }, 'https://bad-cdn.other.test/pixel.png', 'ERR_CERT_DATE_INVALID', {}, cbSub);
    expect(cbSub).toHaveBeenCalledWith(false);
    expect(win.webContents.send).not.toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'state',
      state: expect.objectContaining({ error: 'The site certificate could not be verified.' }),
    }));

    const cbMain = vi.fn();
    wc.emit('certificate-error', { preventDefault: vi.fn() }, 'https://app.example.com/dashboard', 'ERR_CERT_DATE_INVALID', {}, cbMain);
    expect(cbMain).toHaveBeenCalledWith(false);
    expect(win.webContents.send).toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'state',
      state: expect.objectContaining({ error: 'The site certificate could not be verified.' }),
    }));
  });

  it('disables background throttling and enforces native SSRF webRequest guard for managed tabs, then cleans up on closeSession', async () => {
    let onBeforeRequestCb: ((details: any, cb: (res: any) => void) => void) | null = null;
    const onBeforeRequest = vi.fn((_filterOrNull: any, cb?: any) => {
      onBeforeRequestCb = typeof cb === 'function' ? cb : null;
    });
    const setProxy = vi.fn(async () => {});
    mocks.profile.webRequest = { onBeforeRequest, onBeforeSendHeaders: vi.fn() };
    mocks.profile.setProxy = setProxy;

    const host = new EmbeddedBrowserHost(win, {
      resolveOutboundProxy: () => ({ mode: 'custom', url: 'http://127.0.0.1:7897', noProxy: '' }),
    });
    const manual = host.ensure(owner('manual'));
    mocks.views[0].webContents.id = 101;
    expect(setProxy).toHaveBeenCalledWith(expect.objectContaining({ mode: 'fixed_servers', proxyRules: 'http://127.0.0.1:7897' }));

    const res = await host.executeManagedCommand({
      version: 1,
      op: 'createSession',
      sessionId: 'sess-guard',
      conversationId: 'conv-guard',
      policy: { allowedPrivateHosts: ['127.0.0.1'] },
    });
    expect(res.ok).toBe(true);
    const managedWc = mocks.views[1].webContents;
    managedWc.id = 202;
    managedWc.setBackgroundThrottling = vi.fn();

    // Re-invoke createSession so numeric id is registered cleanly.
    await host.executeManagedCommand({
      version: 1,
      op: 'createSession',
      sessionId: 'sess-guard',
      conversationId: 'conv-guard',
      policy: { allowedPrivateHosts: ['127.0.0.1'] },
    });
    expect(managedWc.setBackgroundThrottling).toHaveBeenCalledWith(false);
    expect(onBeforeRequestCb).toBeTypeOf('function');

    // Cloud metadata SSRF is blocked for managed tab.
    const cbMeta = vi.fn();
    onBeforeRequestCb!({ webContentsId: 202, url: 'http://169.254.169.254/latest/meta-data/' }, cbMeta);
    expect(cbMeta).toHaveBeenCalledWith({ cancel: true });

    // Allowed private host (127.0.0.1) passes for managed tab.
    const cbAllowedLocal = vi.fn();
    onBeforeRequestCb!({ webContentsId: 202, url: 'http://127.0.0.1:8080/api' }, cbAllowedLocal);
    expect(cbAllowedLocal).toHaveBeenCalledWith({});

    // Other private IPs are blocked for managed tab, but allowed for manual browsing tab (101).
    const cbPrivateManaged = vi.fn();
    onBeforeRequestCb!({ webContentsId: 202, url: 'http://192.168.1.10/admin' }, cbPrivateManaged);
    expect(cbPrivateManaged).toHaveBeenCalledWith({ cancel: true });
    const cbPrivateManual = vi.fn();
    onBeforeRequestCb!({ webContentsId: 101, url: 'http://192.168.1.10/admin' }, cbPrivateManual);
    expect(cbPrivateManual).toHaveBeenCalledWith({});

    // Closing the managed session restores background throttling and detaches the webRequest guard.
    await host.executeManagedCommand({ version: 1, op: 'closeSession', sessionId: 'sess-guard' });
    expect(managedWc.setBackgroundThrottling).toHaveBeenCalledWith(true);
    expect(onBeforeRequest).toHaveBeenLastCalledWith(null);
    expect(manual.id).toBeTruthy();
  });

  it('commits about:blank on uncommitted managed tabs without emitting about:blank to renderer and updates state on did-start-navigation', async () => {
    const host = new EmbeddedBrowserHost(win);
    const res = await host.executeManagedCommand({
      version: 1,
      op: 'createSession',
      sessionId: 'sess-blank',
      conversationId: 'conv-blank',
    });
    expect(res.ok).toBe(true);
    const wc = mocks.views[0].webContents;
    expect(wc.loadURL).toHaveBeenCalledWith('about:blank');
    expect(win.webContents.send).not.toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'open-managed-tab',
      url: 'about:blank',
    }));

    win.webContents.send.mockClear();
    wc.emit('did-start-navigation', {}, 'https://kyfw.12306.cn/otn/resources/login.html', false, true);
    expect(win.webContents.send).toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'state',
      state: expect.objectContaining({
        url: 'https://kyfw.12306.cn/otn/resources/login.html',
        loading: true,
      }),
    }));
  });

  it('makes close() idempotent for already-destroyed or missing tabs and notifies renderer on page self-close but not dispose()', async () => {
    const host = new EmbeddedBrowserHost(win);
    const a = host.ensure(owner('popup-tab'));
    host.present(a.id, { x: 0, y: 0, width: 300, height: 300 });
    win.webContents.send.mockClear();

    // Simulate a page calling window.close() inside the WebContentsView.
    const wc = mocks.views[0].webContents;
    wc.dead = true;
    wc.emit('destroyed');

    expect(win.webContents.send).toHaveBeenCalledWith('browser:event', {
      kind: 'closed',
      tabId: a.id,
      workspaceTabId: 'popup-tab',
      scope: 'parent',
    });
    // Closing the already-destroyed tab or an unknown tab ID must succeed cleanly instead of throwing.
    await expect(host.close(a.id)).resolves.toBe(true);
    await expect(host.close('missing-tab-id')).resolves.toBe(true);

    // Host dispose (e.g. conversation/identity switch) must NOT emit 'closed' so other panes keep their tab metadata.
    const b = host.ensure(owner('keep-tab'));
    win.webContents.send.mockClear();
    host.dispose();
    expect(win.webContents.send).not.toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'closed',
      tabId: b.id,
    }));

    // Renderer-initiated close skips redundant 'closed' event; canceling beforeunload resets the flag cleanly.
    const c = host.ensure(owner('renderer-close'));
    const wcC = mocks.views.at(-1).webContents;
    wcC.guard = true;
    win.webContents.send.mockClear();
    expect(await host.close(c.id, { fromRenderer: true })).toBe(false);
    mocks.response = 1;
    expect(await host.close(c.id, { fromRenderer: true })).toBe(true);
    expect(win.webContents.send).not.toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'closed',
      tabId: c.id,
    }));
  });

  it('allows Notion popup-blocker verification, explicit popup windows, and about:blank popups during manual browsing while guarding child navigations and popup limits', () => {
    const host = new EmbeddedBrowserHost(win);
    const tab = host.ensure(owner('notion'));
    const wc = mocks.views[0].webContents;
    const handle = wc.setWindowOpenHandler.mock.calls[0][0];

    // Notion verifyNoPopupBlockerHtmlAndRedirect (even without popup dimensions) opens as a controlled same-partition popup.
    const notionRes = handle({
      url: 'https://app.notion.com/verifyNoPopupBlockerHtmlAndRedirect?redirectUrl=https%3A%2F%2Faccounts.google.com',
      features: '',
      disposition: 'foreground-tab',
    });
    expect(notionRes).toMatchObject({
      action: 'allow',
      overrideBrowserWindowOptions: {
        parent: win,
        webPreferences: { session: mocks.profile, sandbox: true, contextIsolation: true, nodeIntegration: false },
      },
    });

    // Explicit popup window features (e.g. third-party SSO) and about:blank popups are allowed with clamped dimensions.
    const ssoRes = handle({
      url: 'https://sso.corp.example/login',
      features: 'width=640,height=720',
      disposition: 'new-window',
    });
    expect(ssoRes).toMatchObject({
      action: 'allow',
      overrideBrowserWindowOptions: { width: 640, height: 720 },
    });
    const blankRes = handle({
      url: 'about:blank',
      features: 'popup=yes,width=500,height=600',
      disposition: 'new-window',
    });
    expect(blankRes).toMatchObject({ action: 'allow' });

    // popup=no explicitly requests a tab rather than a popup window.
    win.webContents.send.mockClear();
    expect(handle({
      url: 'https://example.com/article',
      features: 'popup=no,width=640',
      disposition: 'foreground-tab',
    })).toEqual({ action: 'deny' });
    expect(win.webContents.send).toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'popup',
      url: 'https://example.com/article',
    }));

    // Non-HTTP protocols remain blocked even with popup features.
    expect(handle({ url: 'javascript:alert(1)', features: 'width=500,height=600', disposition: 'new-window' })).toEqual({ action: 'deny' });

    // Under readOnly automation, explicit popups do not spawn OS child windows.
    host.present(tab.id, { x: 0, y: 0, width: 300, height: 300 }, { readOnly: true });
    expect(handle({ url: 'about:blank', features: 'width=500,height=600', disposition: 'new-window' })).toEqual({ action: 'deny' });
    host.present(tab.id, { x: 0, y: 0, width: 300, height: 300 }, { readOnly: false });

    // Child popup windows enforce HTTP/HTTPS-only navigation, strict cert rejection, popup caps, and cleanup on dispose().
    const makeChildWin = () => {
      const childWc = Object.assign(new EventEmitter(), {
        getUserAgent: () => 'Chrome/136.0.0.0 Electron/36.0.0',
        setUserAgent: vi.fn(),
        setWindowOpenHandler: vi.fn(),
      });
      let destroyed = false;
      const childWin = Object.assign(new EventEmitter(), {
        webContents: childWc,
        isDestroyed: () => destroyed,
        close: vi.fn(() => {
          destroyed = true;
          childWin.emit('closed');
        }),
      });
      return { childWin, childWc };
    };

    const children = [makeChildWin(), makeChildWin(), makeChildWin(), makeChildWin()];
    for (const { childWin } of children) {
      wc.emit('did-create-window', childWin);
    }
    const { childWc } = children[0]!;
    expect(childWc.setWindowOpenHandler).toHaveBeenCalledTimes(1);
    const preventFile = vi.fn();
    childWc.emit('will-navigate', { preventDefault: preventFile }, 'file:///etc/passwd');
    expect(preventFile).toHaveBeenCalledTimes(1);
    const preventHttp = vi.fn();
    childWc.emit('will-navigate', { preventDefault: preventHttp }, 'https://accounts.google.com/o/oauth2/v2/auth');
    expect(preventHttp).not.toHaveBeenCalled();
    const certCb = vi.fn();
    childWc.emit('certificate-error', { preventDefault: vi.fn() }, 'https://bad.test/', 'ERR_CERT', {}, certCb);
    expect(certCb).toHaveBeenCalledWith(false);

    // 5th concurrent popup is denied while 4 popups are still open.
    expect(handle({ url: 'https://sso.corp.example/login', features: 'width=500,height=600', disposition: 'new-window' })).toEqual({ action: 'deny' });

    // Closing one popup frees capacity; disposing the host closes remaining popups.
    children[0]!.childWin.close();
    expect(handle({ url: 'https://sso.corp.example/login', features: 'width=500,height=600', disposition: 'new-window' })).toMatchObject({ action: 'allow' });
    host.dispose();
    expect(children[1]!.childWin.close).toHaveBeenCalledTimes(1);
    expect(children[2]!.childWin.close).toHaveBeenCalledTimes(1);
    expect(children[3]!.childWin.close).toHaveBeenCalledTimes(1);
  });
});

describe('embedded browser sleep, LRU cap, and managed closeSession cleanup', () => {
  it('sleeps oldest non-protected tabs beyond maxLiveViews without emitting closed, wakes with original id/URL, and supports closing sleeping tabs', async () => {
    const host = new EmbeddedBrowserHost(win, { maxLiveViews: 2, hardMaxLiveViews: 4 });
    const a = host.ensure(owner('tab-a'));
    host.navigate(a.id, 'https://a.example.com/path');
    mocks.views[0].webContents.guard = true; // beforeunload must not block background sleep

    const b = host.ensure(owner('tab-b'));
    host.navigate(b.id, 'https://b.example.com/');
    host.present(b.id, { x: 0, y: 0, width: 400, height: 300 }); // active tab is protected

    win.webContents.send.mockClear();
    const c = host.ensure(owner('tab-c'));
    expect(c.id).toBeTruthy();

    // tab-a was put to sleep; tab-b (active) stayed alive.
    expect(mocks.views[0].webContents.dead).toBe(true);
    expect(mocks.views[1].webContents.dead).toBe(false);
    expect(win.webContents.send).toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'state',
      state: expect.objectContaining({ id: a.id, workspaceTabId: 'tab-a', url: 'https://a.example.com/path', sleeping: true }),
    }));
    expect(win.webContents.send).not.toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'closed',
      tabId: a.id,
    }));

    // Waking tab-a reuses its id, restores its URL, and sleeps tab-c (non-active).
    const wokenA = host.ensure(owner('tab-a'));
    expect(wokenA.id).toBe(a.id);
    expect(wokenA.sleeping).toBe(false);
    expect(wokenA.url).toBe('https://a.example.com/path');
    const wokenView = mocks.views.at(-1);
    expect(wokenView.webContents.loadURL).toHaveBeenCalledWith('https://a.example.com/path');
    expect(mocks.views[2].webContents.dead).toBe(true); // tab-c slept

    // Closing a sleeping tab succeeds cleanly without recreating a WebContentsView.
    const viewsBeforeClose = mocks.views.length;
    await expect(host.close(c.id)).resolves.toBe(true);
    expect(mocks.views.length).toBe(viewsBeforeClose);
    host.dispose();
  });

  it('sleeps idle background tabs on sweepIdleTabs while protecting active and granted tabs', () => {
    const host = new EmbeddedBrowserHost(win, { maxLiveViews: 6, idleSleepMs: 60_000 });
    const idleTab = host.ensure(owner('idle-tab'));
    const activeTab = host.ensure(owner('active-tab'));
    const grantedTab = host.ensure(owner('granted-tab'));
    host.navigate(grantedTab.id, 'https://granted.example.com/');
    host.present(activeTab.id, { x: 0, y: 0, width: 400, height: 300 });
    host.registerLocalGrant({
      grantId: 'g-1',
      tabId: grantedTab.id,
      conversationId: 'conv-1',
      transcriptId: 'tr-1',
      origin: 'https://granted.example.com',
      mode: 'read',
      documentGeneration: 1,
    });

    const slept = host.sweepIdleTabs(Date.now() + 120_000);
    expect(slept).toEqual([idleTab.id]);
    expect(mocks.views[0].webContents.dead).toBe(true);
    expect(mocks.views[1].webContents.dead).toBe(false);
    expect(mocks.views[2].webContents.dead).toBe(false);
    host.dispose();
  });

  it('closes hidden managed tabs on closeSession while keeping a visible managed tab open', async () => {
    const host = new EmbeddedBrowserHost(win);

    // 1. Hidden managed session tab -> closed and removed on closeSession.
    await host.executeManagedCommand({
      version: 1,
      op: 'createSession',
      sessionId: 'sess-hidden',
      conversationId: 'conv-hidden',
    });
    const hiddenWc = mocks.views[0].webContents;
    win.webContents.send.mockClear();
    await host.executeManagedCommand({ version: 1, op: 'closeSession', sessionId: 'sess-hidden' });
    expect(hiddenWc.dead).toBe(true);
    expect(win.webContents.send).toHaveBeenCalledWith('browser:event', expect.objectContaining({
      kind: 'closed',
      workspaceTabId: 'managed-browser:conv-hidden',
    }));

    // 2. Visible managed session tab -> stays alive as idle while user is watching it.
    await host.executeManagedCommand({
      version: 1,
      op: 'createSession',
      sessionId: 'sess-visible',
      conversationId: 'conv-visible',
    });
    const visibleWc = mocks.views[1].webContents;
    const visibleTabId = (host as unknown as { managedSessions: Map<string, { activeTabId: string }> }).managedSessions.get('sess-visible')!.activeTabId;
    host.present(visibleTabId, { x: 0, y: 0, width: 600, height: 800 });
    await host.executeManagedCommand({ version: 1, op: 'closeSession', sessionId: 'sess-visible' });
    expect(visibleWc.dead).toBe(false);
    host.dispose();
  });
});
