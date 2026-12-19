import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import {
  BrowserWindow,
  WebContentsView,
  dialog,
  nativeTheme,
  session,
  shell,
  type IpcMain,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  AGENT_OVERLAY_PICK_BINDING,
  buildAgentOverlayVisibilityScript,
  buildElementPickerScript,
  type BrowserObservationDownload,
  type PickedBrowserElement,
} from '@xopcai/browser-control-contract';
import {
  EMBEDDED_BROWSER_MAX_RUN_TTL_MS,
  EMBEDDED_BROWSER_PENDING_TTL_MS,
  EMBEDDED_BROWSER_PROTOCOL_VERSION,
  type DesktopManagedBrowserReply,
  type DesktopManagedBrowserRequest,
  type EmbeddedBrowserCommand,
  type EmbeddedBrowserGrantMode,
  type EmbeddedBrowserReply,
  type SiteSessionHandoffProvider,
  type SiteSessionHandoffState,
} from '@xopcai/browser-control-contract/embedded';

import { DesktopFillReceiver } from '../../src/browser/vault/desktop-fill.js';
import { credentialFillScript, totpFillScript } from '../../src/browser/vault/fill-script.js';
import { resolveStateDir } from '../../src/config/paths.js';
import { getShellWindowBackground } from '../generated/shell-tokens.js';
import { getElectronShellColorScheme } from '../ipc/system-settings-ipc.js';
import { assertTrustedRenderer } from '../ipc/trusted-renderer.js';
import { ElectronManagedBrowserExecutor } from './managed-executor.js';
import { EmbeddedBrowserNativeExecutor } from './native-executor.js';
import {
  buildCompatibleBrowserUserAgent,
  EmbeddedBrowserProfileStore,
  sanitizeSecChUaHeaders,
} from './profile-store.js';
import { SiteSessionHandoffManager } from './site-handoff.js';
import { fillSiteLogin, SiteLoginStore } from './site-login.js';
import type { BrowserSiteLoginRequest } from '../ipc/electron-api-contract.js';
import { browserHttpUrl, clipBrowserBounds } from './url-policy.js';
import type {
  BrowserBounds,
  EmbeddedBrowserAvailability,
  EmbeddedBrowserControlState,
  EmbeddedBrowserEvent,
  EmbeddedBrowserGrantResult,
  EmbeddedBrowserHandoffView,
  EmbeddedBrowserState,
} from './types.js';

export interface EmbeddedTabGrantRecord {
  grantId: string;
  tabId: string;
  workspaceTabId: string;
  conversationId: string;
  transcriptId: string;
  origin: string;
  mode: EmbeddedBrowserGrantMode;
  epoch: number;
  status: 'pending' | 'active' | 'paused' | 'needs_user' | 'cross_origin_blocked';
  documentGeneration: number;
  issuedAt: number;
  expiresAt: number;
  maxExpiresAt: number;
  lastLeaseAt: number;
  reason?: string;
  assistanceWaitId?: string;
  blockedUrl?: string;
}

export interface EmbeddedBrowserHostOptions {
  userDataDir?: string;
  resolveVerifiedGatewayId?: () => string | undefined;
  handoffProviders?: SiteSessionHandoffProvider[];
  openExternalUrl?: (url: string) => Promise<void>;
  onGrantRevoked?: (grant: EmbeddedTabGrantRecord, reason: string) => void;
  onGrantPaused?: (grant: EmbeddedTabGrantRecord, reason: string) => void;
}

export interface EmbeddedBrowserControlBridge {
  availability(): Promise<EmbeddedBrowserAvailability>;
  requestGrant(input: { tabId: string; conversationId: string; mode: EmbeddedBrowserGrantMode }): Promise<EmbeddedBrowserGrantResult>;
  takeover(input: { tabId: string; reason?: string }): Promise<{ ok: boolean; waitId?: string; error?: string }>;
  resume(input: { tabId: string; conversationId: string; waitId?: string; mode?: EmbeddedBrowserGrantMode }): Promise<EmbeddedBrowserGrantResult>;
  stopGrant(input: { tabId: string; reason?: string }): Promise<{ ok: boolean }>;
  approveCrossOrigin(input: { tabId: string; allowNavigate: boolean; reauthorize?: boolean }): Promise<{ ok: boolean; grantId?: string; error?: string }>;
}

const OAUTH_POPUP_HOST_PATTERN = /(?:^|\.)(?:accounts\.google\.com|accounts\.youtube\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|auth0\.com|okta\.com|github\.com|gitlab\.com|slack\.com|feishu\.cn|larksuite\.com|dingtalk\.com|id\.atlassian\.com|notion\.so|linear\.app|figma\.com|vercel\.com|auth\.openai\.com|claude\.ai)$/i;
const OAUTH_POPUP_PATH_PATTERN = /\/(?:oauth|oauth2|authorize|login|signin|sso|auth|saml|oidc)(?:\/|$|\?)/i;

function isSafeLoopbackScreencastUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'ws:') return false;
    if (parsed.hostname !== '127.0.0.1') return false;
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
    if (parsed.pathname !== '/') return false;
    const token = parsed.searchParams.get('token');
    return Boolean(token && token.length >= 16);
  } catch {
    return false;
  }
}

function isSafeLoopbackPublisherUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:') return false;
    if (parsed.hostname !== '127.0.0.1') return false;
    const port = Number(parsed.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
    if (parsed.pathname !== '/') return false;
    const token = parsed.searchParams.get('token');
    return Boolean(token && token.length >= 16);
  } catch {
    return false;
  }
}

function shouldAllowControlledAuthPopup(details: Electron.HandlerDetails, safeUrl: string): boolean {
  const features = (details.features ?? '').toLowerCase();
  const hasPopupDimensions = /\b(?:width|height|popup)\s*=/.test(features);
  try {
    const parsed = new URL(safeUrl);
    if (OAUTH_POPUP_HOST_PATTERN.test(parsed.hostname) && (hasPopupDimensions || OAUTH_POPUP_PATH_PATTERN.test(parsed.pathname))) {
      return true;
    }
    if (hasPopupDimensions && OAUTH_POPUP_PATH_PATTERN.test(parsed.pathname)) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

type Entry = {
  view: WebContentsView;
  contents: Electron.WebContents;
  partition: string;
  state: EmbeddedBrowserState;
  requested?: string;
  closing?: (closed: boolean) => void;
  documentGeneration: number;
  navigating: boolean;
  readOnly: boolean;
  programmaticInputDepth: number;
  programmaticNavUrl?: string;
  hideDebounceTimer?: ReturnType<typeof setTimeout>;
  lastPresentedBounds?: BrowserBounds;
  lastEmittedStateJson?: string;
  managedDownloads?: {
    sessionId: string;
    accepting: boolean;
    pending: Set<Promise<void>>;
    files: BrowserObservationDownload[];
  };
};

export class EmbeddedBrowserHost {
  private tabs = new Map<string, Entry>();
  private grantsByTab = new Map<string, EmbeddedTabGrantRecord>();
  private grantsById = new Map<string, EmbeddedTabGrantRecord>();
  private active: string | null = null;
  private identity: string | null = null;
  private screenLocked = false;
  private downloadHandlers = new Map<Electron.Session, (event: Electron.Event, item: Electron.DownloadItem, source: Electron.WebContents) => void>();
  private headerSanitizedSessions = new Set<Electron.Session>();
  private readonly executor = new EmbeddedBrowserNativeExecutor();
  private readonly managedExecutor = new ElectronManagedBrowserExecutor();
  private readonly vaultReceiver = new DesktopFillReceiver();
  private readonly managedSessions = new Map<string, {
    sessionId: string;
    conversationId: string;
    activeTabId: string;
    tabIds: string[];
    status: 'running' | 'thinking' | 'needs_user' | 'idle';
    actionLabel?: string;
    reason?: string;
  }>();
  private readonly activePickers = new Map<string, () => void>();
  private readonly publisherWindows = new Map<string, { sessionId: string; window: BrowserWindow }>();
  private readonly screencastStreams = new Map<string, { sessionId: string; stop: () => Promise<void> }>();
  private readonly profileStore?: EmbeddedBrowserProfileStore;
  private readonly siteLogins?: SiteLoginStore;
  readonly handoff: SiteSessionHandoffManager;

  constructor(private win: BrowserWindow, private readonly options: EmbeddedBrowserHostOptions = {}) {
    if (options.userDataDir) {
      this.profileStore = new EmbeddedBrowserProfileStore(options.userDataDir);
      this.siteLogins = new SiteLoginStore(options.userDataDir);
    }
    this.handoff = new SiteSessionHandoffManager(
      {
        openExternalUrl: async (url) => {
          if (options.openExternalUrl) await options.openExternalUrl(url);
          else await shell.openExternal(url);
        },
        navigateTab: async (tabId, url) => {
          const tab = this.entry(tabId);
          const target = browserHttpUrl(url);
          tab.requested = target;
          this.update(tab, { error: undefined, notice: undefined, crashed: false, url: target });
          await tab.contents.loadURL(target);
        },
        getTabUrl: (tabId) => {
          const tab = this.tabs.get(tabId);
          if (!tab || tab.contents.isDestroyed()) return undefined;
          return tab.contents.getURL() || tab.requested || tab.state.url || undefined;
        },
        pauseTabControl: (tabId, reason) => {
          this.pauseGrantForTab(tabId, reason);
        },
        onStateChanged: (tabId, handoffState) => {
          const tab = this.tabs.get(tabId);
          if (tab) this.update(tab, { handoff: this.buildHandoffView(tab, handoffState) });
        },
      },
      options.handoffProviders,
    );

    this.managedExecutor.setOverlayStopHandler((wc) => {
      this.handleOverlayStopFromWebContents(wc);
    });
    this.managedExecutor.setOverlayTakeoverHandler((wc) => {
      this.handleOverlayTakeoverFromWebContents(wc);
    });
    win.on('closed', () => this.dispose());
    win.webContents.on('render-process-gone', () => this.dispose());
    win.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) this.dispose();
    });
    win.on('minimize', () => {
      this.hideActive();
      this.pauseAllActiveGrants('window_minimized');
    });
    win.on('hide', () => {
      this.hideActive();
      this.pauseAllActiveGrants('window_hidden');
    });
    // NOTE: Normal OS window blur (switching to another desktop app while xopc stays visible)
    // intentionally does NOT pause or revoke an active embedded tab grant.
  }

  hasFocusedTab(): boolean {
    if (!this.active) return false;
    const tab = this.tabs.get(this.active);
    if (!tab || tab.contents.isDestroyed()) return false;
    return typeof tab.contents.isFocused === 'function' ? tab.contents.isFocused() : false;
  }

  navigateFocusedTab(direction: 'back' | 'forward'): boolean {
    if (!this.active || !this.hasFocusedTab()) return false;
    const tab = this.tabs.get(this.active);
    if (!tab || tab.contents.isDestroyed()) return false;
    if (!tab.readOnly) {
      this.command(tab.state.id, direction);
    }
    return true;
  }

  private emit(event: EmbeddedBrowserEvent) {
    if (!this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
      this.win.webContents.send('browser:event', event);
    }
  }

  private entry(id: string): Entry {
    const tab = this.tabs.get(id);
    if (!tab || tab.contents.isDestroyed()) throw new Error('Browser tab is unavailable');
    return tab;
  }

  private buildControlView(tab: Entry): EmbeddedBrowserControlState | undefined {
    const grant = this.grantsByTab.get(tab.state.id);
    if (!grant) return undefined;
    return {
      tabId: grant.tabId,
      workspaceTabId: grant.workspaceTabId,
      status: grant.status,
      grantId: grant.grantId,
      conversationId: grant.conversationId,
      origin: grant.origin,
      mode: grant.mode,
      epoch: grant.epoch,
      ...(grant.reason ? { reason: grant.reason } : {}),
      ...(grant.assistanceWaitId ? { assistanceWaitId: grant.assistanceWaitId } : {}),
      ...(grant.blockedUrl ? { blockedUrl: grant.blockedUrl } : {}),
      expiresAt: grant.expiresAt,
    };
  }

  private buildHandoffView(tab: Entry, activeState?: SiteSessionHandoffState): EmbeddedBrowserHandoffView | undefined {
    const url = tab.contents.isDestroyed() ? tab.state.url : (tab.contents.getURL() || tab.requested || tab.state.url);
    const provider = this.handoff.matchProviderForUrl(url);
    const tx = activeState ?? this.handoff.getState(tab.state.id);
    if (!provider && !tx) return undefined;
    return {
      available: Boolean(provider),
      providerId: tx?.providerId ?? provider?.id,
      providerLabel: provider?.label,
      ...(tx ? {
        transactionId: tx.transactionId,
        status: tx.status,
        accountHint: tx.accountHint,
        verifiedAccount: tx.verifiedAccount,
        error: tx.error,
      } : {}),
    };
  }

  private update(tab: Entry, patch: Partial<EmbeddedBrowserState> = {}) {
    if (tab.contents.isDestroyed()) return;
    const wc = tab.contents;
    Object.assign(
      tab.state,
      {
        url: tab.state.error
          ? tab.requested ?? wc.getURL()
          : wc.getURL() === 'about:blank'
            ? tab.requested ?? ''
            : wc.getURL() || tab.requested || '',
        title: wc.getTitle() || 'Browser',
        loading: wc.isLoading(),
        canGoBack: wc.navigationHistory.canGoBack(),
        canGoForward: wc.navigationHistory.canGoForward(),
      },
      patch,
    );
    tab.state.control = this.buildControlView(tab);
    if (!('handoff' in patch)) {
      tab.state.handoff = this.buildHandoffView(tab);
    }
    const serialized = JSON.stringify(tab.state);
    if (serialized === tab.lastEmittedStateJson) return;
    tab.lastEmittedStateJson = serialized;
    this.emit({ kind: 'state', state: { ...tab.state } });
  }

  private resolvePartitionKey(rendererIdentity: string): { ownerKey: string; partition: string } {
    const verifiedGatewayId = this.options.resolveVerifiedGatewayId?.();
    if (verifiedGatewayId && this.profileStore) {
      const record = this.profileStore.resolveForVerifiedGateway(verifiedGatewayId);
      return { ownerKey: `gateway:${verifiedGatewayId}`, partition: record.partition };
    }
    const partition = this.profileStore
      ? this.profileStore.legacyPartitionForIdentity(rendererIdentity)
      : `persist:xopc-browser-${new EmbeddedBrowserProfileStore('').legacyPartitionForIdentity(rendererIdentity).slice('persist:xopc-browser-'.length)}`;
    return { ownerKey: rendererIdentity, partition };
  }

  ensure(input: { workspaceTabId: string; scope: string; identity: string }): EmbeddedBrowserState {
    for (const value of [input?.workspaceTabId, input?.scope, input?.identity]) {
      if (typeof value !== 'string' || !value || value.length > 1024) throw new Error('Invalid browser tab owner');
    }
    const { ownerKey, partition } = this.resolvePartitionKey(input.identity);
    if (this.identity !== ownerKey) {
      this.dispose();
      this.identity = ownerKey;
    }
    const existing = [...this.tabs.values()].find((t) => t.state.workspaceTabId === input.workspaceTabId);
    if (existing) {
      existing.state.scope = input.scope;
      return { ...existing.state };
    }
    if (this.tabs.size >= 24) throw new Error('Close a browser tab before opening another (limit: 24)');

    const profile = session.fromPartition(partition);
    if (!this.downloadHandlers.has(profile)) {
      let compatUa = '';
      if (typeof profile.getUserAgent === 'function' && typeof profile.setUserAgent === 'function') {
        compatUa = buildCompatibleBrowserUserAgent(profile.getUserAgent());
        if (compatUa && compatUa !== profile.getUserAgent()) {
          profile.setUserAgent(compatUa);
        }
      }
      if (!this.headerSanitizedSessions.has(profile) && typeof profile.webRequest?.onBeforeSendHeaders === 'function') {
        const effectiveUa = compatUa || (typeof profile.getUserAgent === 'function' ? profile.getUserAgent() : '');
        profile.webRequest.onBeforeSendHeaders((details, callback) => {
          callback({ requestHeaders: sanitizeSecChUaHeaders(details.requestHeaders, effectiveUa) });
        });
        this.headerSanitizedSessions.add(profile);
      }
      profile.setPermissionCheckHandler(() => false);
      profile.setPermissionRequestHandler((wc, permission, callback) => {
        callback(false);
        const tab = [...this.tabs.values()].find((t) => t.contents === wc);
        if (tab) this.update(tab, { notice: `Site permission blocked: ${permission}` });
      });
      profile.setDevicePermissionHandler(() => false);
    }

    const view = new WebContentsView({
      webPreferences: {
        session: profile,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        navigateOnDragDrop: false,
      },
    });
    view.setBounds({ x: 0, y: 0, width: 1280, height: 720 });
    view.setBackgroundColor(getShellWindowBackground(getElectronShellColorScheme(), nativeTheme.shouldUseDarkColors));
    view.setVisible(false);
    const tab: Entry = {
      view,
      contents: view.webContents,
      partition,
      state: {
        id: randomUUID(),
        workspaceTabId: input.workspaceTabId,
        scope: input.scope,
        url: '',
        title: 'Browser',
        loading: false,
        canGoBack: false,
        canGoForward: false,
      },
      documentGeneration: 1,
      navigating: false,
      readOnly: false,
      programmaticInputDepth: 0,
    };
    this.tabs.set(tab.state.id, tab);

    const wc = view.webContents;
    wc.setAudioMuted(true);
    wc.on('before-input-event', (event, keyInput) => {
      if (tab.readOnly && tab.programmaticInputDepth === 0) {
        event.preventDefault();
        return;
      }
      if (keyInput.type !== 'keyDown' || !(keyInput.meta || keyInput.control)) return;
      const key = keyInput.key.toLowerCase();
      if (key === 'w' && !keyInput.shift && !keyInput.alt) {
        event.preventDefault();
        if (!this.win.isDestroyed() && !this.win.webContents.isDestroyed()) {
          this.win.webContents.focus();
          this.win.webContents.send('menu:close-active', { embeddedBrowserFocused: true });
        }
        return;
      }
      if (key === 'l') {
        event.preventDefault();
        this.win.webContents.focus();
        this.emit({ kind: 'focus-address', workspaceTabId: tab.state.workspaceTabId });
      }
      if (key === 'r') {
        event.preventDefault();
        this.command(tab.state.id, 'reload');
      }
    });
    wc.on('before-mouse-event', (event, mouse) => {
      if (tab.readOnly && tab.programmaticInputDepth === 0) {
        event.preventDefault();
        // While readOnly blocks accidental page interaction, still honor clicks on
        // the bottom-center floating dock ("Take over" / "Stop") so the user can
        // take control or stop the assistant immediately.
        const managedStatus = tab.state.managed?.status;
        if (
          mouse?.type === 'mouseDown'
          && (managedStatus === 'running' || managedStatus === 'thinking' || managedStatus === 'needs_user')
          && typeof mouse.x === 'number'
          && typeof mouse.y === 'number'
        ) {
          const dockRects = this.managedExecutor.getOverlayDockRects(wc);
          const pad = 5;
          const hit = (rect?: { x: number; y: number; width: number; height: number }) => Boolean(
            rect
            && mouse.x >= rect.x - pad
            && mouse.x <= rect.x + rect.width + pad
            && mouse.y >= rect.y - pad
            && mouse.y <= rect.y + rect.height + pad,
          );
          if (dockRects && (dockRects.stop || dockRects.takeover)) {
            if (hit(dockRects.stop)) {
              this.handleOverlayStopFromWebContents(wc);
            } else if (hit(dockRects.takeover)) {
              this.handleOverlayTakeoverFromWebContents(wc);
            }
          } else {
            const bounds = tab.lastPresentedBounds
              ?? (typeof tab.view.getBounds === 'function' ? tab.view.getBounds() : undefined);
            if (
              bounds
              && bounds.width > 0
              && bounds.height > 0
              && mouse.y >= bounds.height - 68
              && mouse.y <= bounds.height
            ) {
              const dx = mouse.x - bounds.width / 2;
              if (dx >= 54 && dx <= 126) {
                this.handleOverlayStopFromWebContents(wc);
              } else if (dx >= -16 && dx < 54) {
                this.handleOverlayTakeoverFromWebContents(wc);
              }
            }
          }
        }
      }
    });

    wc.setWindowOpenHandler((details) => {
      let safeUrl: string;
      try {
        safeUrl = browserHttpUrl(details.url);
      } catch {
        this.update(tab, { notice: 'This link uses an unsupported protocol.' });
        return { action: 'deny' };
      }

      const activeGrant = this.getActiveControlGrant(tab.state.id);
      if (activeGrant) {
        // Never allow popups under Agent control; pause and hand back to user.
        this.markCrossOriginBlocked(tab, activeGrant, safeUrl, 'agent_popup_blocked');
        return { action: 'deny' };
      }

      // Allow controlled same-partition OAuth/SSO popups during manual browsing so window.opener works.
      if (shouldAllowControlledAuthPopup(details, safeUrl)) {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            parent: this.win,
            modal: false,
            width: 520,
            height: 680,
            autoHideMenuBar: true,
            webPreferences: {
              session: profile,
              nodeIntegration: false,
              contextIsolation: true,
              sandbox: true,
              webSecurity: true,
              webviewTag: false,
              navigateOnDragDrop: false,
            },
          },
        };
      }

      this.emit({ kind: 'popup', url: safeUrl, scope: tab.state.scope, sourceTabId: tab.state.workspaceTabId });
      return { action: 'deny' };
    });

    wc.on('did-create-window', (childWin) => {
      try {
        const childWc = childWin.webContents;
        if (typeof childWc.getUserAgent === 'function' && typeof childWc.setUserAgent === 'function') {
          const compat = buildCompatibleBrowserUserAgent(childWc.getUserAgent());
          if (compat && compat !== childWc.getUserAgent()) childWc.setUserAgent(compat);
        }
        childWc.setWindowOpenHandler(() => ({ action: 'deny' }));
      } catch { /* ignore child popup setup errors */ }
    });

    wc.on('will-navigate', (event, url) => {
      let safeUrl: string;
      try {
        safeUrl = browserHttpUrl(url);
      } catch {
        event.preventDefault();
        this.update(tab, { notice: 'This navigation was blocked.' });
        return;
      }
      this.handleMainFrameNavigationAttempt(event, tab, safeUrl);
    });

    wc.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
      // Subframe redirects (ads, analytics, silent SSO iframes) must not falsely block or revoke main-frame grants.
      if (isMainFrame === false) return;
      let safeUrl: string;
      try {
        safeUrl = browserHttpUrl(url);
      } catch {
        event.preventDefault();
        this.update(tab, { notice: 'This redirect was blocked.' });
        return;
      }
      this.handleMainFrameNavigationAttempt(event, tab, safeUrl);
    });

    wc.on('will-attach-webview', (event) => event.preventDefault());
    wc.on('certificate-error', (event, _url, _error, _certificate, callback) => {
      event.preventDefault();
      callback(false);
      this.update(tab, { error: 'The site certificate could not be verified.' });
    });
    wc.on('did-start-navigation', (_event, url, inPlace, main) => {
      if (main) {
        if (!inPlace) {
          tab.navigating = true;
          try {
            tab.requested = browserHttpUrl(url);
          } catch {
            /* Unsupported navigations are blocked separately. */
          }
        }
      }
    });
    wc.on('did-start-loading', () => this.update(tab, { error: undefined, crashed: false }));
    wc.on('did-stop-loading', () => {
      tab.navigating = false;
      tab.programmaticNavUrl = undefined;
      this.update(tab);
    });
    wc.on('did-navigate', (_event, url) => {
      tab.documentGeneration += 1;
      tab.navigating = false;
      tab.programmaticNavUrl = undefined;
      this.reconcileGrantAfterNavigation(tab, url);
      this.update(tab);
    });
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame !== false) {
        tab.documentGeneration += 1;
        this.reconcileGrantAfterNavigation(tab, url);
      }
      this.update(tab);
    });
    wc.on('page-title-updated', () => this.update(tab));
    wc.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame) {
        tab.navigating = false;
        tab.programmaticNavUrl = undefined;
        if (code !== -3) this.update(tab, { error: `Page could not be loaded (${code}).`, loading: false });
      }
    });
    wc.on('render-process-gone', () => {
      tab.navigating = false;
      view.setVisible(false);
      this.revokeGrantForTab(tab.state.id, 'render_process_gone');
      this.executor.clearTab(tab.state.id);
      this.managedExecutor.clearTab(tab.state.id);
      void this.managedExecutor.detachSession(tab.contents);
      this.update(tab, { crashed: true, loading: false, error: 'This page stopped responding. Reload to recover.' });
    });
    wc.on('will-prevent-unload', (event) => {
      const leave =
        dialog.showMessageBoxSync(this.win, {
          type: 'question',
          message: 'Leave this page?',
          detail: 'Changes you made on this page may not be saved.',
          buttons: ['Stay', 'Leave'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        }) === 1;
      if (leave) event.preventDefault();
      else {
        tab.closing?.(false);
        tab.closing = undefined;
      }
    });
    wc.on('destroyed', () => {
      clearTimeout(tab.hideDebounceTimer);
      this.revokeGrantForTab(tab.state.id, 'tab_closed');
      this.handoff.cancel(tab.state.id, 'tab_closed');
      this.executor.clearTab(tab.state.id);
      this.managedExecutor.clearTab(tab.state.id);
      void this.managedExecutor.detachSession(tab.contents);
      if (this.active === tab.state.id) this.hideActive();
      this.tabs.delete(tab.state.id);
      tab.closing?.(true);
    });

    if (!this.downloadHandlers.has(profile)) {
      const download = (_event: Electron.Event, item: Electron.DownloadItem, source: Electron.WebContents) => {
        const target = [...this.tabs.values()].find((t) => t.contents === source);
        if (!target) return;
        const managed = target.managedDownloads;
        if (managed?.accepting) {
          this.stageManagedDownload(managed, item);
          return;
        }
        item.setSaveDialogOptions({ title: 'Save download' });
        this.update(target, { notice: `Downloading ${item.getFilename()}` });
        let lastProgressAt = 0;
        let lastPercent = -1;
        item.on('updated', () => {
          const now = Date.now();
          const total = item.getTotalBytes();
          const percent = total > 0 ? Math.round((item.getReceivedBytes() / total) * 100) : -1;
          if (percent >= 0 && percent === lastPercent && now - lastProgressAt < 500) return;
          if (now - lastProgressAt < 250) return;
          lastProgressAt = now;
          lastPercent = percent;
          this.update(target, {
            notice:
              percent >= 0
                ? `Downloading ${item.getFilename()} (${percent}%)`
                : `Downloading ${item.getFilename()}`,
          });
        });
        item.once('done', (_event, state) =>
          this.update(target, {
            notice: state === 'completed' ? `Downloaded ${item.getFilename()}` : `Download ${state}`,
          }),
        );
      };
      profile.on('will-download', download);
      this.downloadHandlers.set(profile, download);
    }

    return { ...tab.state };
  }

  private stageManagedDownload(downloads: NonNullable<Entry['managedDownloads']>, item: Electron.DownloadItem): void {
    const filename = basename(item.getFilename()).replace(/[^\w.-]/g, '_').replace(/^[._-]+/, '') || 'download';
    const directory = join(resolveStateDir(), 'runtime', 'browser-staging', 'downloads', randomUUID());
    const path = join(directory, filename);
    const record = (outcome: Pick<BrowserObservationDownload, 'sizeBytes' | 'failed'>) => {
      downloads.files.push({ filename, path, ...outcome });
      if (downloads.files.length > 20) downloads.files.shift();
    };
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
    } catch {
      record({ failed: true });
      item.cancel();
      return;
    }
    item.setSavePath(path);
    const pending = new Promise<void>(resolve => {
      item.on('updated', (_event, state) => {
        if (state === 'interrupted') item.cancel();
      });
      item.once('done', (_event, state) => {
        record(state === 'completed' ? { sizeBytes: item.getReceivedBytes() } : { failed: true });
        resolve();
      });
    });
    downloads.pending.add(pending);
    void pending.then(() => downloads.pending.delete(pending));
  }

  private getActiveControlGrant(tabId: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsByTab.get(tabId);
    if (!grant) return undefined;
    if (grant.status !== 'active') return undefined;
    return grant;
  }

  private handleMainFrameNavigationAttempt(event: Electron.Event, tab: Entry, safeUrl: string): void {
    const grant = this.grantsByTab.get(tab.state.id);
    if (!grant) return;
    let nextOrigin: string;
    try {
      nextOrigin = new URL(safeUrl).origin;
    } catch {
      return;
    }
    if (nextOrigin === grant.origin) return;

    if (grant.status === 'active') {
      // Agent-controlled cross-origin navigation is blocked and paused for user decision.
      event.preventDefault();
      this.markCrossOriginBlocked(tab, grant, safeUrl, 'cross_origin_navigation');
      return;
    }

    // Pending or paused grants are invalidated if the user manually navigates cross-origin.
    this.revokeGrantForTab(tab.state.id, 'user_cross_origin_navigation');
  }

  private reconcileGrantAfterNavigation(tab: Entry, url: string): void {
    const grant = this.grantsByTab.get(tab.state.id);
    if (!grant) return;
    grant.documentGeneration = tab.documentGeneration;
    let currentOrigin = '';
    try {
      currentOrigin = new URL(url).origin;
    } catch {
      currentOrigin = '';
    }
    if (currentOrigin && currentOrigin !== grant.origin) {
      this.revokeGrantForTab(tab.state.id, 'origin_changed');
    }
  }

  private markCrossOriginBlocked(tab: Entry, grant: EmbeddedTabGrantRecord, blockedUrl: string, reason: string): void {
    grant.epoch += 1;
    grant.status = 'cross_origin_blocked';
    grant.blockedUrl = blockedUrl;
    grant.reason = reason;
    this.options.onGrantPaused?.({ ...grant }, reason);
    this.update(tab, { notice: `Blocked cross-origin navigation to ${new URL(blockedUrl).origin}. Confirm to continue or take over.` });
  }

  // ── Tab snapshot & grant management ──────────────────────────────────────

  inspectTabForGrant(tabId: string): {
    tabId: string;
    workspaceTabId: string;
    url: string;
    origin: string;
    title: string;
    documentGeneration: number;
    visible: boolean;
  } | null {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.contents.isDestroyed()) return null;
    const rawUrl = tab.contents.getURL() || tab.requested || tab.state.url;
    let safeUrl: string;
    try {
      safeUrl = browserHttpUrl(rawUrl);
    } catch {
      return null;
    }
    const origin = new URL(safeUrl).origin;
    return {
      tabId: tab.state.id,
      workspaceTabId: tab.state.workspaceTabId,
      url: safeUrl,
      origin,
      title: tab.contents.getTitle() || tab.state.title || origin,
      documentGeneration: tab.documentGeneration,
      visible: this.active === tab.state.id && !this.win.isDestroyed() && this.win.isVisible() && !this.win.isMinimized() && !this.screenLocked,
    };
  }

  getTabGrant(tabId: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsByTab.get(tabId);
    return grant ? { ...grant } : undefined;
  }

  getGrantById(grantId: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsById.get(grantId);
    return grant ? { ...grant } : undefined;
  }

  listGrants(): EmbeddedTabGrantRecord[] {
    return [...this.grantsByTab.values()].map((g) => ({ ...g }));
  }

  registerLocalGrant(input: {
    grantId: string;
    tabId: string;
    conversationId: string;
    transcriptId: string;
    origin: string;
    mode: EmbeddedBrowserGrantMode;
    documentGeneration: number;
    issuedAt?: number;
    expiresAt?: number;
    maxExpiresAt?: number;
  }): EmbeddedTabGrantRecord {
    const tab = this.entry(input.tabId);
    // Supersede any previous grant on this tab.
    if (this.grantsByTab.has(input.tabId)) {
      this.revokeGrantForTab(input.tabId, 'superseded');
    }
    const now = input.issuedAt ?? Date.now();
    const record: EmbeddedTabGrantRecord = {
      grantId: input.grantId,
      tabId: tab.state.id,
      workspaceTabId: tab.state.workspaceTabId,
      conversationId: input.conversationId,
      transcriptId: input.transcriptId,
      origin: input.origin,
      mode: input.mode,
      epoch: 1,
      status: 'pending',
      documentGeneration: input.documentGeneration,
      issuedAt: now,
      expiresAt: input.expiresAt ?? (now + EMBEDDED_BROWSER_PENDING_TTL_MS),
      maxExpiresAt: input.maxExpiresAt ?? (now + EMBEDDED_BROWSER_MAX_RUN_TTL_MS),
      lastLeaseAt: now,
    };
    this.grantsByTab.set(tab.state.id, record);
    this.grantsById.set(record.grantId, record);
    this.update(tab);
    return { ...record };
  }

  activateGrant(grantId: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsById.get(grantId);
    if (!grant) return undefined;
    if (grant.status === 'pending') {
      grant.status = 'active';
      grant.lastLeaseAt = Date.now();
      grant.expiresAt = Math.min(grant.maxExpiresAt, Date.now() + EMBEDDED_BROWSER_MAX_RUN_TTL_MS);
      const tab = this.tabs.get(grant.tabId);
      if (tab) this.update(tab);
    }
    return { ...grant };
  }

  touchGrantLease(grantId: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsById.get(grantId);
    if (!grant || grant.status !== 'active') return undefined;
    grant.lastLeaseAt = Date.now();
    return { ...grant };
  }

  markGrantNeedsUser(tabId: string, waitId: string, reason: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsByTab.get(tabId);
    if (!grant) return undefined;
    grant.epoch += 1;
    grant.status = 'needs_user';
    grant.assistanceWaitId = waitId;
    grant.reason = reason;
    const tab = this.tabs.get(tabId);
    if (tab) this.update(tab, { notice: reason });
    return { ...grant };
  }

  pauseGrantForTab(tabId: string, reason: string, waitId?: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsByTab.get(tabId);
    if (!grant || !['pending', 'active', 'cross_origin_blocked'].includes(grant.status)) return undefined;
    grant.epoch += 1;
    grant.status = waitId ? 'needs_user' : 'paused';
    grant.reason = reason;
    if (waitId) grant.assistanceWaitId = waitId;
    const snapshot = { ...grant };
    this.options.onGrantPaused?.(snapshot, reason);
    const tab = this.tabs.get(tabId);
    if (tab) this.update(tab);
    return snapshot;
  }

  pauseAllActiveGrants(reason: string): void {
    for (const grant of [...this.grantsByTab.values()]) {
      if (grant.status === 'active') {
        this.pauseGrantForTab(grant.tabId, reason);
      }
    }
  }

  revokeGrantForTab(tabId: string, reason: string): EmbeddedTabGrantRecord | undefined {
    const grant = this.grantsByTab.get(tabId);
    if (!grant) return undefined;
    grant.epoch += 1;
    grant.reason = reason;
    const snapshot = { ...grant };
    this.grantsByTab.delete(tabId);
    this.grantsById.delete(grant.grantId);
    this.options.onGrantRevoked?.(snapshot, reason);
    const tab = this.tabs.get(tabId);
    if (tab && !tab.contents.isDestroyed()) this.update(tab);
    return snapshot;
  }

  revokeAllGrants(reason: string): void {
    for (const tabId of [...this.grantsByTab.keys()]) {
      this.revokeGrantForTab(tabId, reason);
    }
  }

  setScreenLocked(locked: boolean): void {
    this.screenLocked = locked;
    if (locked) {
      this.pauseAllActiveGrants('screen_locked');
    }
  }

  async executeEmbeddedCommand(command: EmbeddedBrowserCommand, signal?: AbortSignal): Promise<EmbeddedBrowserReply> {
    const grant = this.grantsById.get(command.grantId);
    if (!grant) {
      return {
        version: 1,
        dispatch: 'notStarted',
        epoch: command.epoch,
        documentGeneration: 0,
        result: { ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Embedded browser grant was not found or was revoked.' } },
      };
    }
    const tab = this.tabs.get(grant.tabId);
    if (!tab || tab.contents.isDestroyed()) {
      this.revokeGrantForTab(grant.tabId, 'tab_unavailable');
      return {
        version: 1,
        dispatch: 'notStarted',
        epoch: grant.epoch,
        documentGeneration: 0,
        result: { ok: false, error: { code: 'SESSION_NOT_FOUND', message: 'Embedded browser tab is no longer available.' } },
      };
    }

    if (command.input.action === 'close') {
      const reply = await this.executor.execute(
        {
          tabId: tab.state.id,
          contents: tab.contents,
          documentGeneration: () => tab.documentGeneration,
          isNavigating: () => tab.navigating,
          isGrantValid: () => ({ ok: true, epoch: grant.epoch, origin: grant.origin, mode: grant.mode }),
          markProgrammaticNavigation: () => {},
        },
        command,
        signal,
      );
      this.revokeGrantForTab(tab.state.id, 'run_closed');
      return reply;
    }

    // Activate pending grant on first verified command for this run.
    if (grant.status === 'pending') {
      this.activateGrant(grant.grantId);
    }

    return this.executor.execute(
      {
        tabId: tab.state.id,
        contents: tab.contents,
        documentGeneration: () => tab.documentGeneration,
        isNavigating: () => tab.navigating,
        markProgrammaticNavigation: (url) => {
          tab.programmaticNavUrl = url;
        },
        isGrantValid: () => {
          const live = this.grantsById.get(command.grantId);
          if (!live || live.tabId !== tab.state.id) {
            return { ok: false, code: 'DRIVER_UNAVAILABLE', message: 'Embedded browser grant was revoked.' };
          }
          if (live.conversationId !== command.conversationId) {
            return { ok: false, code: 'DRIVER_UNAVAILABLE', message: 'Embedded browser grant belongs to another conversation.' };
          }
          if (live.status !== 'active') {
            return { ok: false, code: 'DRIVER_UNAVAILABLE', message: `Embedded browser control is ${live.status}${live.reason ? ` (${live.reason})` : ''}.` };
          }
          const now = Date.now();
          if (now > live.expiresAt || now > live.maxExpiresAt) {
            this.revokeGrantForTab(tab.state.id, 'grant_expired');
            return { ok: false, code: 'DRIVER_UNAVAILABLE', message: 'Embedded browser grant expired. Re-authorize to continue.' };
          }
          if (this.screenLocked || this.win.isDestroyed() || this.win.isMinimized() || !this.win.isVisible()) {
            return { ok: false, code: 'DRIVER_UNAVAILABLE', message: 'Embedded browser window is hidden, minimized, or locked.' };
          }
          if (this.active !== tab.state.id) {
            return { ok: false, code: 'DRIVER_UNAVAILABLE', message: 'The authorized embedded browser tab is not currently visible.' };
          }
          let currentOrigin = '';
          try {
            currentOrigin = new URL(tab.contents.getURL() || tab.requested || '').origin;
          } catch {
            currentOrigin = '';
          }
          if (currentOrigin !== live.origin) {
            this.revokeGrantForTab(tab.state.id, 'origin_mismatch');
            return { ok: false, code: 'DRIVER_UNAVAILABLE', message: 'The embedded browser tab navigated away from the authorized site.' };
          }
          return { ok: true, epoch: live.epoch, origin: live.origin, mode: live.mode };
        },
      },
      command,
      signal,
    );
  }

  // ── Existing browser navigation & layout APIs ────────────────────────────

  navigate(id: string, url: string) {
    const tab = this.entry(id);
    const target = browserHttpUrl(url);
    const grant = this.grantsByTab.get(id);
    if (grant && new URL(target).origin !== grant.origin) {
      this.revokeGrantForTab(id, 'user_navigated_cross_origin');
    }
    tab.requested = target;
    this.update(tab, { error: undefined, notice: undefined, crashed: false, url: target });
    void tab.contents.loadURL(target).catch(() => {});
  }

  command(id: string, command: string) {
    const tab = this.entry(id);
    const wc = tab.contents;
    if (command === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
    else if (command === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
    else if (command === 'reload') {
      if (tab.state.error && tab.requested) this.navigate(id, tab.requested);
      else {
        this.update(tab, { error: undefined, crashed: false });
        wc.reload();
      }
    } else if (command === 'stop') {
      wc.stop();
      this.update(tab);
    } else if (!['back', 'forward'].includes(command)) {
      throw new Error('Invalid browser command');
    }
  }

  present(id: string, bounds: BrowserBounds | null, options?: { readOnly?: boolean }) {
    if (bounds === null && !this.tabs.has(id)) return;
    const tab = this.entry(id);
    const wasReadOnly = tab.readOnly;
    tab.readOnly = Boolean(options?.readOnly);
    if (!bounds) {
      if (this.active === id) {
        this.hideActive();
        this.pauseGrantForTab(id, 'tab_hidden');
      }
      return;
    }
    const [width, height] = this.win.getContentSize();
    const zoom = this.win.webContents.getZoomFactor();
    const clipped = clipBrowserBounds(
      { x: bounds.x * zoom, y: bounds.y * zoom, width: bounds.width * zoom, height: bounds.height * zoom },
      width,
      height,
    );
    if (!clipped.width || !clipped.height || this.win.isMinimized() || !this.win.isVisible()) {
      if (this.active === id) {
        this.hideActive();
        // Debounce transient 0x0 layout glitches during resize before pausing active grants.
        clearTimeout(tab.hideDebounceTimer);
        tab.hideDebounceTimer = setTimeout(() => {
          if (this.active !== id) {
            this.pauseGrantForTab(id, 'tab_hidden');
          }
        }, 400);
        tab.hideDebounceTimer.unref?.();
      }
      return;
    }
    clearTimeout(tab.hideDebounceTimer);
    const sameBounds = this.active === id
      && tab.lastPresentedBounds?.x === clipped.x
      && tab.lastPresentedBounds?.y === clipped.y
      && tab.lastPresentedBounds?.width === clipped.width
      && tab.lastPresentedBounds?.height === clipped.height;
    if (sameBounds) {
      // When transitioning out of readOnly (human takeover), immediately focus the native WebContents
      // so the user can type directly into the page without an extra click.
      if (wasReadOnly && !tab.readOnly && !tab.contents.isDestroyed()) {
        tab.contents.focus();
      }
      return;
    }
    if (this.active !== id) {
      const previousActive = this.active;
      this.hideActive();
      if (previousActive) this.pauseGrantForTab(previousActive, 'tab_switched');
      this.win.contentView.addChildView(tab.view);
      this.active = id;
    }
    tab.lastPresentedBounds = clipped;
    tab.view.setBounds(clipped);
    tab.view.setVisible(true);
    tab.contents.setAudioMuted(false);
    if (wasReadOnly && !tab.readOnly && !tab.contents.isDestroyed()) {
      tab.contents.focus();
    }
  }

  private hideActive() {
    const old = this.active && this.tabs.get(this.active);
    if (old) {
      old.lastPresentedBounds = undefined;
      if (!old.contents.isDestroyed()) {
        old.view.setVisible(false);
        old.contents.setAudioMuted(true);
      }
      if (!this.win.isDestroyed()) this.win.contentView.removeChildView(old.view);
    }
    this.active = null;
  }

  close(id: string): Promise<boolean> {
    const tab = this.entry(id);
    if (tab.closing) throw new Error('This tab is already closing');
    return new Promise((resolve) => {
      tab.closing = resolve;
      tab.contents.close({ waitForBeforeUnload: true });
    });
  }

  private buildManagedTabList(session: { activeTabId: string; tabIds: string[] }) {
    return session.tabIds
      .map((id) => this.tabs.get(id))
      .filter((entry): entry is Entry => Boolean(entry && !entry.contents.isDestroyed()))
      .map((entry) => ({
        id: entry.state.id,
        url: entry.contents.getURL() || entry.state.url || 'about:blank',
        title: entry.contents.getTitle() || entry.state.title || 'Browser',
        active: entry.state.id === session.activeTabId,
      }));
  }

  private ensureManagedSessionTab(sessionId: string, conversationId?: string): {
    session: {
      sessionId: string;
      conversationId: string;
      activeTabId: string;
      tabIds: string[];
      status: 'running' | 'thinking' | 'needs_user' | 'idle';
      actionLabel?: string;
      reason?: string;
    };
    tab: Entry;
  } {
    const scope = conversationId?.trim() || sessionId;
    let session = this.managedSessions.get(sessionId);
    if (session) {
      const active = this.tabs.get(session.activeTabId);
      if (active && !active.contents.isDestroyed()) {
        return { session, tab: active };
      }
      session.tabIds = session.tabIds.filter((id) => {
        const entry = this.tabs.get(id);
        return Boolean(entry && !entry.contents.isDestroyed());
      });
      if (session.tabIds.length > 0) {
        session.activeTabId = session.tabIds[0]!;
        return { session, tab: this.tabs.get(session.activeTabId)! };
      }
    }

    const workspaceTabId = `managed-browser:${scope}`;
    const existing = [...this.tabs.values()].find((t) => t.state.workspaceTabId === workspaceTabId && !t.contents.isDestroyed());
    const identity = this.identity || this.options.resolveVerifiedGatewayId?.() || 'managed-desktop';
    const ensured = existing ? existing.state : this.ensure({ workspaceTabId, scope, identity });
    const tab = this.entry(ensured.id);

    session = {
      sessionId,
      conversationId: scope,
      activeTabId: tab.state.id,
      tabIds: [tab.state.id],
      status: 'running',
    };
    this.managedSessions.set(sessionId, session);
    tab.state.managed = {
      sessionId,
      conversationId: scope,
      status: 'running',
    };
    this.emit({
      kind: 'open-managed-tab',
      workspaceTabId,
      scope,
      title: tab.state.title || 'Browser',
      url: tab.state.url || undefined,
    });
    this.update(tab);
    return { session, tab };
  }

  async executeManagedCommand(
    request: DesktopManagedBrowserRequest,
    signal?: AbortSignal,
    launchSecret?: string,
  ): Promise<DesktopManagedBrowserReply> {
    try {
      if (request.op === 'vaultFill') {
        const version = EMBEDDED_BROWSER_PROTOCOL_VERSION;
        const session = this.managedSessions.get(request.sessionId);
        const tab = session && this.tabs.get(session.activeTabId);
        try {
          if (launchSecret && tab && !this.screenLocked && !tab.navigating && !tab.contents.isDestroyed() && !signal?.aborted) {
            const value = this.vaultReceiver.open(launchSecret, request.sessionId, request.sealed);
            if (new URL(tab.contents.getURL()).origin === value.origin) {
              const otp = 'code' in value;
              const script = otp ? totpFillScript(value.origin, value.code) : credentialFillScript(value.origin, value);
              const result = await tab.contents.executeJavaScriptInIsolatedWorld(1001, [{ code: script }]);
              const vault = otp ? { filled: result?.filled === true } : {
                filledUsername: result?.filledUsername === true, filledPassword: result?.filledPassword === true,
              };
              return { version, ok: true, vault };
            }
          }
        } catch {
          // Page exceptions can contain field values. Never forward them to the endpoint.
        }
        return { version, ok: false, error: { code: 'VAULT_FILL_FAILED', message: 'Could not fill this page.' } };
      }

      if (request.op === 'createSession') {
        const { session } = this.ensureManagedSessionTab(request.sessionId, request.conversationId);
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, tabs: this.buildManagedTabList(session) };
      }

      if (request.op === 'closeSession') {
        this.closePublisherWindowsForSession(request.sessionId);
        await this.stopScreencastStreamsForSession(request.sessionId);
        const session = this.managedSessions.get(request.sessionId);
        if (session) {
          session.status = 'idle';
          session.actionLabel = undefined;
          for (const tabId of session.tabIds) {
            const tab = this.tabs.get(tabId);
            if (tab && !tab.contents.isDestroyed()) {
              await this.managedExecutor.updateFloatingPill(tab.contents, null);
              await this.managedExecutor.detachSession(tab.contents);
              this.managedExecutor.clearTab(tabId);
              tab.state.managed = {
                sessionId: session.sessionId,
                conversationId: session.conversationId,
                status: 'idle',
              };
              this.update(tab);
            }
          }
          this.managedSessions.delete(request.sessionId);
        }
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true };
      }

      if (request.op === 'openPublisherPage') {
        if (!isSafeLoopbackPublisherUrl(request.url)) {
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            ok: false,
            error: { code: 'INVALID_PUBLISHER_URL', message: 'Publisher URL must be a token-authenticated 127.0.0.1 loopback page.' },
          };
        }
        this.closePublisherWindow(request.publisherId);
        const allowedOrigin = new URL(request.url).origin;
        const pubWin = new BrowserWindow({
          show: false,
          width: 390,
          height: 844,
          paintWhenInitiallyHidden: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            backgroundThrottling: false,
            partition: `ephemeral-webrtc-pub-${request.publisherId}`,
          },
        });
        pubWin.webContents.setAudioMuted(true);
        pubWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        pubWin.webContents.on('will-navigate', (event, navUrl) => {
          if (!isSafeLoopbackPublisherUrl(navUrl)) event.preventDefault();
        });
        pubWin.webContents.session.setPermissionCheckHandler((_wc, permission, requestingOrigin) => (
          permission === 'media' && requestingOrigin === allowedOrigin
        ));
        pubWin.webContents.session.setPermissionRequestHandler((_wc, permission, callback, details) => {
          const origin = details.requestingUrl ? (() => { try { return new URL(details.requestingUrl).origin; } catch { return ''; } })() : '';
          callback(permission === 'media' && origin === allowedOrigin);
        });
        this.publisherWindows.set(request.publisherId, { sessionId: request.sessionId, window: pubWin });
        pubWin.on('closed', () => {
          const current = this.publisherWindows.get(request.publisherId);
          if (current?.window === pubWin) this.publisherWindows.delete(request.publisherId);
        });
        await pubWin.loadURL(request.url);
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true };
      }

      if (request.op === 'closePublisherPage') {
        this.closePublisherWindow(request.publisherId);
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true };
      }

      if (request.op === 'stopScreencast') {
        await this.stopScreencastStream(request.streamId);
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true };
      }

      if (request.op === 'startScreencast') {
        if (!isSafeLoopbackScreencastUrl(request.url) || typeof WebSocket !== 'function') {
          return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, screencastStarted: false };
        }
        const { session, tab } = this.ensureManagedSessionTab(request.sessionId);
        await this.stopScreencastStream(request.streamId);
        try {
          const started = await this.openNativeScreencastStream(request.streamId, session, tab, {
            url: request.url,
            maxWidth: request.maxWidth,
            maxHeight: request.maxHeight,
            quality: request.quality,
          });
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            ok: true,
            screencastStarted: started,
            tabs: this.buildManagedTabList(session),
          };
        } catch {
          return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, screencastStarted: false };
        }
      }

      if (request.op === 'setStatus') {
        const session = this.managedSessions.get(request.sessionId);
        if (session) {
          session.status = request.status;
          session.actionLabel = request.label;
          session.reason = request.reason;
          const tab = this.tabs.get(session.activeTabId);
          if (tab && !tab.contents.isDestroyed()) {
            const overlayPhase = request.status === 'thinking'
              ? 'thinking'
              : request.status === 'running'
                ? 'acting'
                : request.status === 'needs_user'
                  ? 'needs_user'
                  : 'idle';
            await this.managedExecutor.updateAgentOverlay(tab.contents, {
              phase: overlayPhase,
              ...(request.label ? { label: request.label } : {}),
              ...(overlayPhase === 'needs_user' && request.reason ? { label: request.reason } : {}),
              ...(typeof request.x === 'number' ? { x: request.x } : {}),
              ...(typeof request.y === 'number' ? { y: request.y } : {}),
              showStop: overlayPhase === 'thinking' || overlayPhase === 'acting' || overlayPhase === 'needs_user',
              showTakeover: overlayPhase === 'thinking' || overlayPhase === 'acting' || overlayPhase === 'needs_user',
            });
            tab.state.managed = {
              sessionId: session.sessionId,
              conversationId: session.conversationId,
              status: request.status,
              ...(request.label ? { actionLabel: request.label } : {}),
              ...(request.reason ? { reason: request.reason } : {}),
            };
            this.update(tab);
          }
        }
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true };
      }

      const { session, tab } = this.ensureManagedSessionTab(
        request.sessionId,
        request.op === 'action' ? request.conversationId : undefined,
      );

      if (request.op === 'captureFrame') {
        const frame = await this.managedExecutor.captureFrame(tab.contents, {
          includeFocus: request.includeFocus === true,
          bounds: tab.lastPresentedBounds ?? (typeof tab.view.getBounds === 'function' ? tab.view.getBounds() : undefined),
        });
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, frame, tabs: this.buildManagedTabList(session) };
      }

      if (request.op === 'captureRegion') {
        const frame = await this.managedExecutor.captureRegion(tab.contents, request.region);
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, frame };
      }

      if (request.op === 'setViewportPreset') {
        const viewport = await this.managedExecutor.setViewportPreset(tab.contents, request.preset);
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, viewport };
      }

      if (request.op === 'dispatchInput') {
        if (request.event.kind === 'tab') {
          const action = String(request.event.action ?? '');
          const tabId = typeof request.event.tabId === 'string' ? request.event.tabId : undefined;
          const rawUrl = typeof request.event.url === 'string' ? request.event.url : undefined;
          if (action === 'create') {
            const newWorkspaceTabId = `managed-browser:${session.conversationId}:${randomUUID().slice(0, 6)}`;
            const identity = this.identity || this.options.resolveVerifiedGatewayId?.() || 'managed-desktop';
            const created = this.ensure({ workspaceTabId: newWorkspaceTabId, scope: session.conversationId, identity });
            const newTab = this.entry(created.id);
            session.tabIds.push(newTab.state.id);
            session.activeTabId = newTab.state.id;
            newTab.state.managed = { sessionId: session.sessionId, conversationId: session.conversationId, status: session.status };
            this.emit({ kind: 'open-managed-tab', workspaceTabId: newWorkspaceTabId, scope: session.conversationId, title: 'Browser', url: rawUrl });
            if (rawUrl) {
              try {
                const safeUrl = browserHttpUrl(rawUrl);
                newTab.requested = safeUrl;
                void newTab.contents.loadURL(safeUrl).catch(() => {});
              } catch { /* ignore invalid url */ }
            }
          } else if (action === 'activate' && tabId && session.tabIds.includes(tabId) && this.tabs.has(tabId)) {
            session.activeTabId = tabId;
            const switched = this.tabs.get(tabId)!;
            this.emit({ kind: 'open-managed-tab', workspaceTabId: switched.state.workspaceTabId, scope: session.conversationId, title: switched.state.title, url: switched.state.url });
          } else if (action === 'close' && tabId && session.tabIds.length > 1) {
            const targetTab = this.tabs.get(tabId);
            if (targetTab && !targetTab.contents.isDestroyed()) targetTab.contents.close();
            session.tabIds = session.tabIds.filter((id) => id !== tabId);
            if (session.activeTabId === tabId && session.tabIds.length > 0) {
              session.activeTabId = session.tabIds[0]!;
            }
          }
          return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, tabs: this.buildManagedTabList(session) };
        }
        if (request.event.kind === 'navigate' && request.event.action === 'goto' && typeof request.event.url === 'string') {
          try {
            const safeUrl = browserHttpUrl(request.event.url);
            tab.requested = safeUrl;
            this.update(tab, { error: undefined, notice: undefined, crashed: false, url: safeUrl });
            await tab.contents.loadURL(safeUrl).catch(() => {});
          } catch { /* reject unsupported protocol silently */ }
          return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, tabs: this.buildManagedTabList(session) };
        }
        tab.programmaticInputDepth += 1;
        try {
          await this.managedExecutor.dispatchInteractiveInput(
            tab.contents,
            request.event,
            tab.lastPresentedBounds ?? (typeof tab.view.getBounds === 'function' ? tab.view.getBounds() : undefined),
          );
        } finally {
          tab.programmaticInputDepth = Math.max(0, tab.programmaticInputDepth - 1);
        }
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, tabs: this.buildManagedTabList(session) };
      }

      if (request.op === 'action') {
        const input = request.input;
        if (input.action === 'tabs') {
          if (input.operation === 'create') {
            const newWorkspaceTabId = `managed-browser:${session.conversationId}:${randomUUID().slice(0, 6)}`;
            const identity = this.identity || this.options.resolveVerifiedGatewayId?.() || 'managed-desktop';
            const created = this.ensure({ workspaceTabId: newWorkspaceTabId, scope: session.conversationId, identity });
            const newTab = this.entry(created.id);
            session.tabIds.push(newTab.state.id);
            session.activeTabId = newTab.state.id;
            newTab.state.managed = { sessionId: session.sessionId, conversationId: session.conversationId, status: 'running' };
            this.emit({ kind: 'open-managed-tab', workspaceTabId: newWorkspaceTabId, scope: session.conversationId, title: 'Browser', url: input.url });
            if (input.url) {
              const navRes = await this.managedExecutor.execute(
                {
                  tabId: newTab.state.id,
                  contents: newTab.contents,
                  documentGeneration: () => newTab.documentGeneration,
                  markProgrammaticNavigation: (u) => { newTab.programmaticNavUrl = u; newTab.requested = u; },
                  setActionLabel: (label) => {
                    session.actionLabel = label;
                    newTab.state.managed = { sessionId: session.sessionId, conversationId: session.conversationId, status: 'running', ...(label ? { actionLabel: label } : {}) };
                    this.update(newTab);
                  },
                },
                session.sessionId,
                { action: 'navigate', url: input.url },
                request.policy,
                signal,
              );
              return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, result: navRes };
            }
          } else if (input.operation === 'activate' && input.tabId) {
            if (session.tabIds.includes(input.tabId) && this.tabs.has(input.tabId)) {
              session.activeTabId = input.tabId;
              const switched = this.tabs.get(input.tabId)!;
              this.emit({ kind: 'open-managed-tab', workspaceTabId: switched.state.workspaceTabId, scope: session.conversationId, title: switched.state.title, url: switched.state.url });
            }
          } else if (input.operation === 'close' && input.tabId) {
            const targetTab = this.tabs.get(input.tabId);
            if (targetTab && !targetTab.contents.isDestroyed()) targetTab.contents.close();
            session.tabIds = session.tabIds.filter((id) => id !== input.tabId);
            if (session.activeTabId === input.tabId && session.tabIds.length > 0) {
              session.activeTabId = session.tabIds[0]!;
            }
          }
          const tabList = session.tabIds
            .map((id) => this.tabs.get(id))
            .filter((entry): entry is Entry => Boolean(entry && !entry.contents.isDestroyed()))
            .map((entry) => ({
              id: entry.state.id,
              url: entry.contents.getURL() || entry.state.url || 'about:blank',
              title: entry.contents.getTitle() || entry.state.title || 'Browser',
              active: entry.state.id === session.activeTabId,
            }));
          const activeEntry = this.tabs.get(session.activeTabId);
          const obsRes = activeEntry && !activeEntry.contents.isDestroyed()
            ? await this.managedExecutor.execute(
                {
                  tabId: activeEntry.state.id,
                  contents: activeEntry.contents,
                  documentGeneration: () => activeEntry.documentGeneration,
                  markProgrammaticNavigation: () => {},
                  setActionLabel: () => {},
                },
                session.sessionId,
                { action: 'observe', visual: 'never' },
                request.policy,
                signal,
              )
            : undefined;
          return {
            version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
            ok: true,
            result: {
              ok: true,
              receipt: {
                action: 'tabs',
                risk: 'read',
                durationMs: 1,
                verified: true,
                tabs: tabList,
                ...(obsRes && obsRes.ok && obsRes.receipt.observation ? { observation: obsRes.receipt.observation } : {}),
              },
            },
          };
        }

        if (tab.managedDownloads?.sessionId !== session.sessionId) {
          tab.managedDownloads = { sessionId: session.sessionId, accepting: false, pending: new Set(), files: [] };
        }
        const downloads = tab.managedDownloads;
        downloads.accepting = true;
        tab.programmaticInputDepth += 1;
        const result = await this.managedExecutor.execute(
          {
            tabId: tab.state.id,
            contents: tab.contents,
            documentGeneration: () => tab.documentGeneration,
            markProgrammaticNavigation: (u) => {
              tab.programmaticNavUrl = u;
              tab.requested = u;
              this.update(tab, { error: undefined, notice: undefined, crashed: false, url: u });
            },
            setActionLabel: (label) => {
              session.status = 'running';
              session.actionLabel = label;
              tab.state.managed = {
                sessionId: session.sessionId,
                conversationId: session.conversationId,
                status: 'running',
                ...(label ? { actionLabel: label } : {}),
              };
              this.update(tab);
            },
          },
          session.sessionId,
          input,
          request.policy,
          signal,
        ).finally(() => {
          downloads.accepting = false;
          tab.programmaticInputDepth = Math.max(0, tab.programmaticInputDepth - 1);
        });
        if (downloads.pending.size) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              Promise.all(downloads.pending),
              new Promise<void>(resolve => { timer = setTimeout(resolve, 2000); }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        const observation = result.ok ? result.receipt.observation : result.error.observation;
        if (observation && downloads.files.length) {
          observation.downloads = [...downloads.files];
        }
        return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: true, result, tabs: this.buildManagedTabList(session) };
      }

      return { version: EMBEDDED_BROWSER_PROTOCOL_VERSION, ok: false, error: { code: 'INVALID_INPUT', message: 'Unsupported managed browser operation' } };
    } catch (error) {
      return {
        version: EMBEDDED_BROWSER_PROTOCOL_VERSION,
        ok: false,
        error: { code: 'DRIVER_UNAVAILABLE', message: error instanceof Error ? error.message : String(error) },
      };
    }
  }

  async siteLogin(input: BrowserSiteLoginRequest): Promise<{ ok: boolean; saved?: boolean; error?: string }> {
    const tab = this.tabs.get(input?.tabId);
    const store = this.siteLogins;
    const url = tab && URL.parse(tab.contents.getURL());
    if (!store || !tab || !url || url.protocol !== 'https:' || url.origin !== input.origin
      || this.active !== input.tabId || this.screenLocked || tab.navigating || tab.state.managed || this.grantsByTab.has(input.tabId)) {
      return { ok: false, error: 'Use the saved login from a visible HTTPS tab under your control.' };
    }
    try {
      if (input.action === 'forget') {
        await store.forget(tab.partition, url.origin);
        return { ok: true, saved: false };
      }
      if (!store.available()) return { ok: false, error: 'The operating system credential store is unavailable.' };
      if (input.action === 'status') return { ok: true, saved: await store.has(tab.partition, url.origin) };
      if (input.action === 'save') {
        if (typeof input.username !== 'string' || !input.username.trim() || input.username.length > 512
          || typeof input.password !== 'string' || !input.password || input.password.length > 4096) {
          return { ok: false, error: 'Enter a username and password.' };
        }
        await store.save(tab.partition, url.origin, { username: input.username, password: input.password });
        return { ok: true, saved: true };
      }
      if (input.action !== 'fill') return { ok: false, error: 'Unsupported saved login action.' };
      const frame = tab.contents.mainFrame;
      const generation = tab.documentGeneration;
      const login = await store.get(tab.partition, url.origin);
      if (!login) return { ok: false, saved: false, error: 'No login is saved for this site.' };
      if (this.active !== input.tabId || this.screenLocked || tab.navigating || tab.documentGeneration !== generation
        || this.grantsByTab.has(input.tabId) || tab.contents.mainFrame !== frame) {
        return { ok: false, error: 'The browser changed while reading the saved login.' };
      }
      const filled = await tab.contents.executeJavaScriptInIsolatedWorld(1001, [{
        code: `(${fillSiteLogin.toString()})(${JSON.stringify(url.origin)}, ${JSON.stringify(url.href)}, ${JSON.stringify(login)})`,
      }]);
      return filled === true ? { ok: true, saved: true } : { ok: false, saved: true, error: 'Open the site’s supported sign-in form and try again.' };
    } catch {
      return { ok: false, error: 'The saved login operation could not be completed.' };
    }
  }

  private async openNativeScreencastStream(
    streamId: string,
    session: { sessionId: string; activeTabId: string; tabIds: string[] },
    initialTab: Entry,
    opts: { url: string; maxWidth?: number; maxHeight?: number; quality?: number },
  ): Promise<boolean> {
    const ws = new WebSocket(opts.url);
    let stopped = false;
    let stopCdp: (() => Promise<void>) | undefined;
    let lastMetaJson = '';

    const sendFrame = (frame: { bytes: Uint8Array; width: number; height: number; url: string; title: string }) => {
      if (stopped || ws.readyState !== WebSocket.OPEN) return;
      const meta = JSON.stringify({
        type: 'meta',
        url: frame.url,
        title: frame.title,
        tabs: this.buildManagedTabList(session),
      });
      if (meta !== lastMetaJson) {
        lastMetaJson = meta;
        try { ws.send(meta); } catch { /* ignore */ }
      }
      const packet = Buffer.allocUnsafe(4 + frame.bytes.byteLength);
      packet.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(frame.width))), 0);
      packet.writeUInt16BE(Math.max(1, Math.min(65535, Math.round(frame.height))), 2);
      packet.set(frame.bytes, 4);
      try { ws.send(packet); } catch { /* ignore */ }
    };

    const cleanup = async () => {
      if (stopped) return;
      stopped = true;
      this.screencastStreams.delete(streamId);
      const stop = stopCdp;
      stopCdp = undefined;
      await stop?.().catch(() => {});
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch { /* ignore */ }
    };

    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 1500);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(true); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(timer); resolve(false); }, { once: true });
      ws.addEventListener('close', () => { clearTimeout(timer); resolve(false); }, { once: true });
    });
    if (!opened) {
      await cleanup();
      return false;
    }

    ws.addEventListener('close', () => { void cleanup(); }, { once: true });
    ws.addEventListener('error', () => { void cleanup(); }, { once: true });

    try {
      stopCdp = await this.managedExecutor.startNativeScreencast(
        initialTab.contents,
        { maxWidth: opts.maxWidth, maxHeight: opts.maxHeight, quality: opts.quality },
        sendFrame,
      );
    } catch {
      await cleanup();
      return false;
    }

    this.screencastStreams.set(streamId, { sessionId: session.sessionId, stop: cleanup });
    return true;
  }

  private async stopScreencastStream(streamId: string): Promise<void> {
    const entry = this.screencastStreams.get(streamId);
    if (!entry) return;
    this.screencastStreams.delete(streamId);
    await entry.stop().catch(() => {});
  }

  private async stopScreencastStreamsForSession(sessionId: string): Promise<void> {
    const matches = [...this.screencastStreams.entries()].filter(([, entry]) => entry.sessionId === sessionId);
    await Promise.allSettled(matches.map(([streamId]) => this.stopScreencastStream(streamId)));
  }

  private closePublisherWindow(publisherId: string): void {
    const entry = this.publisherWindows.get(publisherId);
    if (!entry) return;
    this.publisherWindows.delete(publisherId);
    if (!entry.window.isDestroyed()) {
      entry.window.destroy();
    }
  }

  private closePublisherWindowsForSession(sessionId: string): void {
    for (const [publisherId, entry] of [...this.publisherWindows.entries()]) {
      if (entry.sessionId === sessionId) {
        this.closePublisherWindow(publisherId);
      }
    }
  }

  private handleOverlayStopFromWebContents(wc: Electron.WebContents): void {
    for (const tab of this.tabs.values()) {
      if (tab.contents !== wc) continue;
      void this.managedExecutor.updateAgentOverlay(wc, { phase: 'idle' });
      const managed = tab.state.managed;
      if (managed) {
        this.emit({
          kind: 'overlay-stop',
          sessionId: managed.sessionId,
          conversationId: managed.conversationId,
          workspaceTabId: tab.state.workspaceTabId,
          tabId: tab.state.id,
        });
      } else {
        this.revokeGrantForTab(tab.state.id, 'user_stop');
        this.emit({
          kind: 'overlay-stop',
          conversationId: tab.state.scope,
          workspaceTabId: tab.state.workspaceTabId,
          tabId: tab.state.id,
        });
      }
      return;
    }
  }

  private handleOverlayTakeoverFromWebContents(wc: Electron.WebContents): void {
    for (const tab of this.tabs.values()) {
      if (tab.contents !== wc) continue;
      void this.managedExecutor.updateAgentOverlay(wc, { phase: 'idle' });
      const managed = tab.state.managed;
      if (managed) {
        this.emit({
          kind: 'overlay-takeover',
          sessionId: managed.sessionId,
          conversationId: managed.conversationId,
          workspaceTabId: tab.state.workspaceTabId,
          tabId: tab.state.id,
        });
      } else {
        this.pauseGrantForTab(tab.state.id, 'user_takeover');
        this.emit({
          kind: 'overlay-takeover',
          conversationId: tab.state.scope,
          workspaceTabId: tab.state.workspaceTabId,
          tabId: tab.state.id,
        });
      }
      return;
    }
  }

  async captureScreenshot(tabId: string): Promise<
    | { ok: true; dataBase64: string; mimeType: 'image/png'; width: number; height: number; url: string; title: string; filename: string }
    | { ok: false; error: string }
  > {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.contents.isDestroyed()) {
      return { ok: false, error: 'Browser tab is not available.' };
    }
    const wc = tab.contents;
    await wc.executeJavaScriptInIsolatedWorld?.(999, [{ code: buildAgentOverlayVisibilityScript(false) }]).catch(() => {});
    try {
      const img = await wc.capturePage();
      if (!img || img.isEmpty()) {
        return { ok: false, error: 'Page screenshot was empty.' };
      }
      const size = img.getSize();
      const png = img.toPNG();
      const rawUrl = wc.getURL() || tab.state.url || '';
      const hostSlug = (() => {
        try { return new URL(rawUrl).hostname.replace(/[^a-z0-9.-]+/gi, '-'); } catch { return 'page'; }
      })();
      return {
        ok: true,
        dataBase64: png.toString('base64'),
        mimeType: 'image/png',
        width: size.width,
        height: size.height,
        url: rawUrl,
        title: wc.getTitle() || tab.state.title || 'Browser',
        filename: `screenshot-${hostSlug}-${Date.now()}.png`,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      await wc.executeJavaScriptInIsolatedWorld?.(999, [{ code: buildAgentOverlayVisibilityScript(true) }]).catch(() => {});
    }
  }

  cancelPickElement(tabId: string): { ok: boolean } {
    const cancel = this.activePickers.get(tabId);
    if (cancel) {
      cancel();
      return { ok: true };
    }
    const tab = this.tabs.get(tabId);
    if (tab && !tab.contents.isDestroyed()) {
      void tab.contents.executeJavaScriptInIsolatedWorld?.(999, [{ code: buildElementPickerScript(false) }]).catch(() => {});
    }
    return { ok: true };
  }

  async pickElement(tabId: string): Promise<
    | { ok: true; element: PickedBrowserElement | null }
    | { ok: false; error: string }
  > {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.contents.isDestroyed()) {
      return { ok: false, error: 'Browser tab is not available.' };
    }
    this.cancelPickElement(tabId);
    const wc = tab.contents;
    const dbg = wc.debugger;
    if (!dbg || typeof dbg.attach !== 'function') {
      return { ok: false, error: 'Element picker requires CDP debugger support.' };
    }
    const wasAttached = dbg.isAttached();
    const pickerWorldName = 'xopc-overlay';
    let pickerContextId: number | undefined;
    const evalPicker = async (code: string) => {
      if (typeof pickerContextId === 'number' && !wc.isDestroyed() && dbg.isAttached()) {
        await dbg.sendCommand('Runtime.evaluate', {
          contextId: pickerContextId,
          expression: code,
          returnByValue: true,
        });
        return;
      }
      await wc.executeJavaScriptInIsolatedWorld?.(999, [{ code }]);
    };
    try {
      if (!wasAttached) dbg.attach('1.3');
      await dbg.sendCommand('Runtime.enable').catch(() => {});
      await dbg.sendCommand('Runtime.addBinding', {
        name: AGENT_OVERLAY_PICK_BINDING,
        executionContextName: pickerWorldName,
      });
      const tree = await dbg.sendCommand('Page.getFrameTree').catch(() => null) as {
        frameTree?: { frame?: { id?: string } };
      } | null;
      const frameId = tree?.frameTree?.frame?.id;
      if (frameId) {
        const world = await dbg.sendCommand('Page.createIsolatedWorld', {
          frameId,
          worldName: pickerWorldName,
          grantUniveralAccess: true,
        }).catch(() => null) as { executionContextId?: number } | null;
        if (typeof world?.executionContextId === 'number') {
          pickerContextId = world.executionContextId;
        }
      }

      return await new Promise((resolve) => {
        let settled = false;
        const finish = (result: { ok: true; element: PickedBrowserElement | null } | { ok: false; error: string }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          this.activePickers.delete(tabId);
          dbg.removeListener('message', onMessage);
          wc.removeListener('destroyed', onDestroyed);
          if (!wc.isDestroyed()) {
            void evalPicker(buildElementPickerScript(false)).catch(() => {});
            if (!wasAttached && dbg.isAttached()) {
              try { dbg.detach(); } catch { /* ignore detach race */ }
            }
          }
          resolve(result);
        };

        const onDestroyed = () => finish({ ok: true, element: null });
        const onMessage = (_event: Electron.Event, method: string, params: unknown) => {
          if (method !== 'Runtime.bindingCalled') return;
          const p = params as { name?: string; payload?: string };
          if (p.name !== AGENT_OVERLAY_PICK_BINDING) return;
          try {
            const parsed = p.payload ? JSON.parse(p.payload) as PickedBrowserElement | null : null;
            finish({ ok: true, element: parsed });
          } catch {
            finish({ ok: true, element: null });
          }
        };

        const timer = setTimeout(() => finish({ ok: true, element: null }), 60_000);
        this.activePickers.set(tabId, () => finish({ ok: true, element: null }));
        dbg.on('message', onMessage);
        wc.once('destroyed', onDestroyed);

        void evalPicker(buildElementPickerScript(true))
          .catch((error: unknown) => {
            finish({ ok: false, error: error instanceof Error ? error.message : String(error) });
          });
      });
    } catch (error) {
      if (!wasAttached && !wc.isDestroyed() && dbg.isAttached()) {
        try { dbg.detach(); } catch { /* ignore */ }
      }
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  dispose() {
    for (const cancel of [...this.activePickers.values()]) cancel();
    this.activePickers.clear();
    for (const publisherId of [...this.publisherWindows.keys()]) {
      this.closePublisherWindow(publisherId);
    }
    for (const streamId of [...this.screencastStreams.keys()]) {
      void this.stopScreencastStream(streamId);
    }
    this.managedSessions.clear();
    this.revokeAllGrants('host_disposed');
    this.handoff.dispose();
    this.hideActive();
    for (const tab of [...this.tabs.values()]) {
      clearTimeout(tab.hideDebounceTimer);
      tab.closing?.(true);
      tab.closing = undefined;
      this.executor.clearTab(tab.state.id);
      this.managedExecutor.clearTab(tab.state.id);
      void this.managedExecutor.detachSession(tab.contents);
      if (!tab.contents.isDestroyed()) tab.contents.close();
    }
    this.tabs.clear();
    for (const profile of this.headerSanitizedSessions) {
      if (typeof profile.webRequest?.onBeforeSendHeaders === 'function') {
        profile.webRequest.onBeforeSendHeaders(null);
      }
    }
    this.headerSanitizedSessions.clear();
    for (const [profile, handler] of this.downloadHandlers) {
      profile.removeListener('will-download', handler);
      profile.setPermissionCheckHandler(null);
      profile.setPermissionRequestHandler(null);
      profile.setDevicePermissionHandler(null);
    }
    this.downloadHandlers.clear();
  }
}

/**
 * Managed main-process registry for the active window's `EmbeddedBrowserHost`,
 * shared across IPC handlers, `DesktopEndpointHost`, Gateway lifecycle, and `powerMonitor`.
 */
export class EmbeddedBrowserService {
  private readonly hosts = new WeakMap<BrowserWindow, EmbeddedBrowserHost>();
  private currentWindow: BrowserWindow | null = null;
  private resolveMainWindow?: () => BrowserWindow | null;
  private controlBridge?: EmbeddedBrowserControlBridge;

  constructor(private readonly options: EmbeddedBrowserHostOptions = {}) {}

  bindWindowResolver(resolver: () => BrowserWindow | null): void {
    this.resolveMainWindow = resolver;
  }

  setControlBridge(bridge: EmbeddedBrowserControlBridge | undefined): void {
    this.controlBridge = bridge;
  }

  getControlBridge(): EmbeddedBrowserControlBridge | undefined {
    return this.controlBridge;
  }

  getOrCreateForWindow(win: BrowserWindow): EmbeddedBrowserHost {
    this.currentWindow = win;
    let host = this.hosts.get(win);
    if (!host) {
      host = new EmbeddedBrowserHost(win, this.options);
      this.hosts.set(win, host);
    }
    return host;
  }

  getActiveHost(): EmbeddedBrowserHost | undefined {
    if (this.currentWindow && !this.currentWindow.isDestroyed()) {
      return this.hosts.get(this.currentWindow);
    }
    const win = this.resolveMainWindow?.();
    if (win && !win.isDestroyed()) {
      return this.getOrCreateForWindow(win);
    }
    return undefined;
  }

  hasFocusedTab(): boolean {
    if (!this.currentWindow || this.currentWindow.isDestroyed()) return false;
    return this.hosts.get(this.currentWindow)?.hasFocusedTab() ?? false;
  }

  navigateFocusedTab(direction: 'back' | 'forward'): boolean {
    if (!this.currentWindow || this.currentWindow.isDestroyed()) return false;
    return this.hosts.get(this.currentWindow)?.navigateFocusedTab(direction) ?? false;
  }

  setScreenLocked(locked: boolean): void {
    this.getActiveHost()?.setScreenLocked(locked);
  }

  revokeAllGrants(reason: string): void {
    this.getActiveHost()?.revokeAllGrants(reason);
  }
}

export function registerBrowserIpc(
  ipc: IpcMain,
  getWindow: () => BrowserWindow | null,
  service?: EmbeddedBrowserService,
): EmbeddedBrowserService {
  const managed = service ?? new EmbeddedBrowserService();
  managed.bindWindowResolver(getWindow);
  const host = (event: IpcMainInvokeEvent) => {
    assertTrustedRenderer(event);
    const win = getWindow();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Browser IPC requires the main application frame');
    }
    return managed.getOrCreateForWindow(win);
  };
  const guardMain = (event: IpcMainInvokeEvent) => {
    assertTrustedRenderer(event);
    const win = getWindow();
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Browser IPC requires the main application frame');
    }
    return win;
  };

  ipc.handle('browser:ensure', (e, input) => host(e).ensure(input));
  ipc.handle('browser:navigate', (e, id, url) => host(e).navigate(id, url));
  ipc.handle('browser:command', (e, id, command) => host(e).command(id, command));
  ipc.handle('browser:present', (e, id, bounds, options) => host(e).present(id, bounds, options));
  ipc.handle('browser:close', (e, id) => host(e).close(id));
  ipc.handle('browser:release', (e) => host(e).dispose());

  ipc.handle('browser:availability', async (e) => {
    guardMain(e);
    const bridge = managed.getControlBridge();
    if (!bridge) return { available: false, reason: 'disconnected', detail: 'Desktop endpoint is not ready.' } satisfies EmbeddedBrowserAvailability;
    return bridge.availability();
  });
  ipc.handle('browser:request-grant', async (e, input) => {
    guardMain(e);
    const bridge = managed.getControlBridge();
    if (!bridge) return { ok: false, code: 'UNAVAILABLE', message: 'Desktop endpoint is not connected.' } satisfies EmbeddedBrowserGrantResult;
    return bridge.requestGrant(input);
  });
  ipc.handle('browser:takeover', async (e, input) => {
    guardMain(e);
    const bridge = managed.getControlBridge();
    if (!bridge) {
      host(e).pauseGrantForTab(input.tabId, input.reason ?? 'user_takeover');
      return { ok: true };
    }
    return bridge.takeover(input);
  });
  ipc.handle('browser:resume', async (e, input) => {
    guardMain(e);
    const bridge = managed.getControlBridge();
    if (!bridge) return { ok: false, code: 'UNAVAILABLE', message: 'Desktop endpoint is not connected.' } satisfies EmbeddedBrowserGrantResult;
    return bridge.resume(input);
  });
  ipc.handle('browser:stop-grant', async (e, input) => {
    guardMain(e);
    const bridge = managed.getControlBridge();
    if (!bridge) {
      host(e).revokeGrantForTab(input.tabId, input.reason ?? 'user_stop');
      return { ok: true };
    }
    return bridge.stopGrant(input);
  });
  ipc.handle('browser:approve-cross-origin', async (e, input) => {
    guardMain(e);
    const bridge = managed.getControlBridge();
    if (!bridge) return { ok: false, error: 'Desktop endpoint is not connected.' };
    return bridge.approveCrossOrigin(input);
  });
  ipc.handle('browser:start-handoff', async (e, input: { tabId: string }) => {
    const h = host(e);
    try {
      const state = await h.handoff.start(input.tabId);
      return { ok: true, state: { available: true, providerId: state.providerId, transactionId: state.transactionId, status: state.status, accountHint: state.accountHint, verifiedAccount: state.verifiedAccount, error: state.error } };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipc.handle('browser:confirm-handoff-switch', async (e, input: { tabId: string; transactionId: string; allow: boolean }) => {
    const h = host(e);
    try {
      const state = await h.handoff.confirmAccountSwitch(input.tabId, input.transactionId, input.allow);
      return { ok: true, state: { available: true, providerId: state.providerId, transactionId: state.transactionId, status: state.status, accountHint: state.accountHint, verifiedAccount: state.verifiedAccount, error: state.error } };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  });
  ipc.handle('browser:cancel-handoff', (e, input: { tabId: string }) => {
    host(e).handoff.cancel(input.tabId, 'user_cancelled');
    return { ok: true };
  });
  ipc.handle('browser:site-login', (e, input: BrowserSiteLoginRequest) => host(e).siteLogin(input));
  ipc.handle('browser:capture-screenshot', (e, id: string) => host(e).captureScreenshot(id));
  ipc.handle('browser:pick-element', (e, id: string) => host(e).pickElement(id));
  ipc.handle('browser:cancel-pick-element', (e, id: string) => host(e).cancelPickElement(id));

  return managed;
}
