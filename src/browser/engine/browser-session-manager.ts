import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

import type { Config } from '../../config/schema.js';
import { resolveStateDir } from '../../config/paths.js';
import type { EndpointToolRuntime } from '../../endpoint-tools/index.js';
import { isCloudCellMode } from '../../infra/cloud-cell-mode.js';
import { getBrowserTabBinding } from '../../storage/sqlite/browser-tab-binding-repository.js';
import { isXopcDatabaseOpen } from '../../storage/sqlite/connection.js';
import type { BrowserActionApproval, BrowserApprovalOutcome } from '../browser-approval.js';
import {
  findDesktopManagedBrowserEndpoint,
  launchUnifiedPlaywrightSession,
  type UnifiedBrowserBackendKind,
  type UnifiedPlaywrightSession,
} from '../cdp-relay/session-launcher.js';
import { BrowserHostFactsLedger, type BrowserHostFacts } from '../host-facts.js';
import { expireBrowserInputFormsForConversation, getActiveBrowserInputForm } from '../input-forms.js';
import type { ManagedBrowserLiveHandle } from '../drivers/browser-driver.js';
import { shutdownAllManagedChrome } from '../managed-chrome/index.js';
import { getSharedSitePlaybookStore, type SitePlaybookStore } from '../playbooks/playbook-store.js';
import {
  formatBrowserRuntimeContext,
  resolveBrowserRuntimeProfile,
  type BrowserRuntimeProfile,
} from '../runtime/browser-profile.js';
import { BrowserUploadStaging } from '../upload-staging.js';
import { assertBrowserUrlAllowed, matchesDomainRule } from '../url-policy.js';
import type { BrowserVaultService } from '../vault/browser-vault.js';
import { BrowserCodeEngine, type BrowserScriptOutcome } from './browser-engine.js';
import { createChromiumWebRtcPublisher } from '../media/chromium-webrtc-publisher.js';
import {
  type SecureFormFillRequest,
  type SecureFormFillResult,
  type SecureFormInspectResult,
  type SecureFormVerifyResult,
} from './secure-form.js';
import { GuardedPageController } from './guarded-page.js';
import { PlaywrightLiveHandle } from './playwright-live-handle.js';

export type BrowserPreferredTarget = 'auto' | 'builtin' | 'chrome';

export interface BrowserLiveSink {
  setSource(
    conversationId: string,
    source: {
      browserSessionId: string;
      handle: ManagedBrowserLiveHandle;
      url: string;
      title: string;
      driver?: BrowserActivityDriver;
      actionLabel?: string;
    },
  ): void;
  clearSource(conversationId: string): void;
  notifyNeedsUser?(conversationId: string): void;
  getControlEpoch?(conversationId: string): number;
}

export interface BrowserSessionManagerOptions {
  getConfig: () => Config['browser'];
  endpointTools?: EndpointToolRuntime;
  getVault?: () => BrowserVaultService | undefined;
  liveSink?: BrowserLiveSink;
  allowedUploadRoots?: () => string[];
  navigationOrigin?: string;
  desktopFillSecret?: string;
  /** Optional override for idle-session reaper sweep cadence (primarily for tests). */
  idleSweepIntervalMs?: number;
  requestApproval?: (conversationId: string, approval: BrowserActionApproval) => Promise<boolean | BrowserApprovalOutcome>;
  requestCrossDomainApproval?: (conversationId: string, fromOrigin: string, toUrl: string) => Promise<boolean | BrowserApprovalOutcome>;
  /** Optional Site Playbook store override (defaults to shared `~/.xopc/browser-playbooks`). */
  playbooks?: SitePlaybookStore;
}

interface ActiveManagedSession {
  sessionId: string;
  conversationId: string;
  targetGroup: 'builtin' | 'chrome' | 'cdp';
  unified: UnifiedPlaywrightSession;
  controller: GuardedPageController;
  liveHandle: PlaywrightLiveHandle;
  engine: BrowserCodeEngine;
  lastUsedAt: number;
  pinned: boolean;
  humanControlled: boolean;
  controlEpoch: number;
  inflight?: Promise<unknown>;
  activeAbort?: AbortController;
}

/**
 * Unified session lifecycle manager for the single `browser({ code })` tool.
 * Owns one QuickJS-WASM + Guarded Playwright session per conversation across
 * Built-in (Electron / Playwright / CDP) and Chrome Extension CDP Relay backends.
 */
export class BrowserSessionManager {
  private readonly sessions = new Map<string, ActiveManagedSession>();
  private readonly pendingLaunches = new Map<string, Promise<ActiveManagedSession>>();
  private readonly recentAutoFills = new Map<string, number>();
  readonly hostFacts = new BrowserHostFactsLedger();
  readonly supportsUserTakeover = true;
  private readonly uploadStaging: BrowserUploadStaging;
  private idleSweepTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly options: BrowserSessionManagerOptions) {
    this.uploadStaging = new BrowserUploadStaging(join(resolveStateDir(), 'browser-staging'));
  }

  hasSessions(): boolean {
    return this.sessions.size > 0;
  }

  getSessionId(conversationId: string): string | undefined {
    return this.sessions.get(conversationId)?.sessionId;
  }

  getLiveHandle(conversationId: string): ManagedBrowserLiveHandle | undefined {
    return this.sessions.get(conversationId)?.liveHandle;
  }

  getHostFacts(conversationId: string): BrowserHostFacts | undefined {
    return this.hostFacts.snapshot(conversationId);
  }

  async getActiveSessionSnapshot(conversationId: string): Promise<{
    sessionId: string;
    url: string;
    title: string;
    driver: BrowserActivityDriver;
    backendKind: UnifiedBrowserBackendKind;
    targetGroup: 'builtin' | 'chrome' | 'cdp';
  } | undefined> {
    const entry = this.sessions.get(conversationId);
    if (!entry || entry.controller.isClosed) return undefined;
    return {
      sessionId: entry.sessionId,
      url: entry.controller.safePageUrl(),
      title: await entry.controller.safePageTitle(),
      driver: toActivityDriver(entry.unified.backendKind),
      backendKind: entry.unified.backendKind,
      targetGroup: entry.targetGroup,
    };
  }

  hasRecentAutoFill(conversationId: string, origin: string, windowMs = 120_000, nowMs = Date.now()): boolean {
    const key = `${conversationId}\0${origin}`;
    const lastAt = this.recentAutoFills.get(key);
    if (!lastAt) return false;
    if (nowMs - lastAt >= windowMs) {
      this.recentAutoFills.delete(key);
      return false;
    }
    return true;
  }

  recordAutoFill(conversationId: string, origin: string, nowMs = Date.now()): void {
    this.recentAutoFills.set(`${conversationId}\0${origin}`, nowMs);
  }

  async inspectSecureForm(
    conversationId: string,
    params: { refs: readonly string[]; submitRef?: string },
  ): Promise<SecureFormInspectResult> {
    const entry = this.sessions.get(conversationId);
    if (!entry || entry.controller.isClosed) {
      return { ok: false, code: 'PAGE_CLOSED', message: 'No active browser session for this conversation.' };
    }
    return entry.controller.inspectSecureForm(params);
  }

  async verifySecureForm(conversationId: string, fillToken: string): Promise<SecureFormVerifyResult> {
    const entry = this.sessions.get(conversationId);
    if (!entry || entry.controller.isClosed) {
      return { ok: false, code: 'PAGE_CLOSED', message: 'No active browser session for this conversation.' };
    }
    if (entry.humanControlled) {
      return { ok: false, code: 'HUMAN_CONTROL_ACTIVE', message: 'The browser is currently under manual human control.' };
    }
    if (entry.inflight) {
      return { ok: false, code: 'SESSION_BUSY', message: 'Another browser action is currently in progress.' };
    }
    return entry.controller.verifySecureForm(fillToken);
  }

  async fillSecureForm(conversationId: string, req: SecureFormFillRequest): Promise<SecureFormFillResult> {
    const entry = this.sessions.get(conversationId);
    if (!entry || entry.controller.isClosed) {
      return { ok: false, code: 'PAGE_CLOSED', message: 'No active browser session for this conversation.' };
    }
    if (entry.humanControlled) {
      return { ok: false, code: 'HUMAN_CONTROL_ACTIVE', message: 'The browser is currently under manual human control.' };
    }
    if (entry.inflight) {
      return { ok: false, code: 'SESSION_BUSY', message: 'Another browser action is currently in progress.' };
    }
    const run = entry.controller.fillSecureForm(req);
    entry.inflight = run;
    try {
      const result = await run;
      entry.lastUsedAt = Date.now();
      return result;
    } finally {
      if (entry.inflight === run) entry.inflight = undefined;
    }
  }

  recordTakeover(
    conversationId: string,
    event: { browserSessionId: string; reason: string; url: string },
  ): void {
    this.hostFacts.recordTakeover(conversationId, event);
  }

  beginHostAudit(conversationId: string): void {
    this.hostFacts.beginAudit(conversationId);
    this.sessions.get(conversationId)?.controller.resetSavedScreenshotQuota();
  }

  async setOverlayStatus(
    conversationId: string,
    status: { phase: 'idle' | 'thinking' | 'acting' | 'needs_user'; label?: string },
  ): Promise<void> {
    this.sessions.get(conversationId)?.liveHandle.emitOverlay({
      phase: status.phase,
      label: status.label,
      targetRect: null,
    });
  }

  async waitForIdle(conversationId: string): Promise<void> {
    const active = this.sessions.get(conversationId);
    if (active?.inflight) {
      await active.inflight.catch(() => {});
    }
  }

  pinSession(conversationId: string): void {
    const active = this.sessions.get(conversationId);
    if (active) {
      active.pinned = true;
      active.lastUsedAt = Date.now();
    }
  }

  unpinSession(conversationId: string): void {
    const active = this.sessions.get(conversationId);
    if (active) {
      active.pinned = false;
      // Refresh idle timestamp on handback/unpin so the idle reaper never kills
      // a freshly logged-in browser before the resumed agent turn invokes it.
      active.lastUsedAt = Date.now();
    }
  }

  setHumanControlled(conversationId: string, activeFlag: boolean): void {
    const active = this.sessions.get(conversationId);
    if (!active) return;
    active.humanControlled = activeFlag;
    active.lastUsedAt = Date.now();
    active.controlEpoch += 1;
    if (activeFlag) {
      active.activeAbort?.abort(new Error('Human took control of browser session.'));
      void active.liveHandle.clearOverlay();
    }
  }

  /** Engage BrowserProtectedState on the active document after external/assistance secret injection. */
  markProtectedValues(conversationId: string, values: readonly string[]): void {
    this.sessions.get(conversationId)?.controller.markProtectedValues(values);
  }

  focusNativeWindowIfAvailable(conversationId: string): void {
    const active = this.sessions.get(conversationId);
    if (active?.unified.hasNativeWindow) {
      void active.unified.focusNativeWindow?.().catch(() => {});
    }
  }

  getExtensionAssistanceTarget(conversationId: string): { endpointId: string; tabId: number; origin: string } | undefined {
    const binding = this.readTabBinding(conversationId);
    if (!binding) return undefined;
    const numericTab = Number(binding.tabId);
    if (!Number.isInteger(numericTab)) return undefined;
    return {
      endpointId: binding.endpointId,
      tabId: numericTab,
      origin: binding.urlOrigin,
    };
  }

  async reloadDriverIfIdle(): Promise<void> {
    // New sessions pick up updated config automatically on next launch.
  }

  describeProfile(conversationId: string): BrowserRuntimeProfile {
    const active = this.sessions.get(conversationId);
    if (active) {
      return profileFromBackendKind(active.unified.backendKind, this.getAttachedBindingMode(conversationId));
    }
    const binding = this.readTabBinding(conversationId);
    if (binding) {
      return {
        ...resolveBrowserRuntimeProfile({
          target: { kind: 'attached_tab', bindingId: binding.id },
          attachedMode: binding.mode,
        }),
        origin: binding.urlOrigin,
      };
    }
    const selectedEndpoint = this.options.endpointTools?.targets.resolve(conversationId);
    if (selectedEndpoint?.kind === 'browser') {
      return resolveBrowserRuntimeProfile({
        driverKind: 'extension',
        target: { kind: 'endpoint', endpointId: selectedEndpoint.endpointId },
      });
    }
    const cfg = this.options.getConfig();
    return resolveBrowserRuntimeProfile({
      configuredDriver: cfg.driver.kind,
      isElectronManaged: Boolean(findDesktopManagedBrowserEndpoint(this.options.endpointTools)),
    });
  }

  getRuntimeContext(conversationId: string): string | undefined {
    if (!this.sessions.has(conversationId) && !this.readTabBinding(conversationId)) return undefined;
    return formatBrowserRuntimeContext(this.describeProfile(conversationId));
  }

  async recoverAssistanceSession(
    conversationId: string,
    url: string,
    preferredTarget?: BrowserPreferredTarget,
  ): Promise<{ sessionId: string; url: string; title: string }> {
    const config = this.options.getConfig();
    const allowedPrivateHosts = config.security?.allowedPrivateHosts ?? [];
    let privateHostAllowed = false;
    try {
      const hostname = new URL(url).hostname;
      privateHostAllowed = allowedPrivateHosts.some((rule) => matchesDomainRule(hostname, rule));
    } catch {
      privateHostAllowed = false;
    }
    assertBrowserUrlAllowed(url, { privateHostAllowed });
    const active = await this.ensureSession(conversationId, preferredTarget ?? 'builtin');
    active.lastUsedAt = Date.now();
    await active.controller.navigateForRecovery(url);
    active.pinned = true;
    active.lastUsedAt = Date.now();
    const currentUrl = active.controller.safePageUrl() || url;
    const currentTitle = await active.controller.safePageTitle();
    this.options.liveSink?.setSource(conversationId, {
      browserSessionId: active.sessionId,
      handle: active.liveHandle,
      url: currentUrl,
      title: currentTitle,
      driver: toActivityDriver(active.unified.backendKind),
    });
    this.options.liveSink?.notifyNeedsUser?.(conversationId);
    return { sessionId: active.sessionId, url: currentUrl, title: currentTitle };
  }

  async executeScript(
    conversationId: string,
    params: {
      code: string;
      timeoutMs?: number;
      browserTarget?: BrowserPreferredTarget;
      signal?: AbortSignal;
      onStatus?: (activityText: string) => void;
    },
  ): Promise<BrowserScriptOutcome & { sessionId: string; backendKind: UnifiedBrowserBackendKind }> {
    let active = await this.ensureSession(conversationId, params.browserTarget);
    // Serialize concurrent scripts on the same conversation so per-script controller state never collides.
    while (active.inflight) {
      if (params.signal?.aborted) {
        throw new Error('Browser script aborted while waiting for prior action.');
      }
      const prior = active.inflight.catch(() => {});
      if (params.signal) {
        let onAbort: (() => void) | undefined;
        try {
          await Promise.race([
            prior,
            new Promise<never>((_resolve, reject) => {
              onAbort = () => reject(new Error('Browser script aborted while waiting for prior action.'));
              params.signal!.addEventListener('abort', onAbort, { once: true });
            }),
          ]);
        } finally {
          if (onAbort) params.signal.removeEventListener('abort', onAbort);
        }
      } else {
        await prior;
      }
      if (params.signal?.aborted) {
        throw new Error('Browser script aborted while waiting for prior action.');
      }
      active = await this.ensureSession(conversationId, params.browserTarget);
    }
    if (active.humanControlled) {
      throw new Error('Browser session is currently controlled by the user. Wait until control is returned.');
    }
    active.lastUsedAt = Date.now();
    const runAbort = new AbortController();
    const onCallerAbort = () => runAbort.abort(params.signal?.reason);
    if (params.signal) {
      if (params.signal.aborted) runAbort.abort(params.signal.reason);
      else params.signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    active.activeAbort = runAbort;

    const runPromise = active.engine.run(active.controller, {
      code: params.code,
      timeoutMs: params.timeoutMs,
      signal: runAbort.signal,
      driverLabel: active.unified.backendKind,
      onStatus: params.onStatus,
    });
    active.inflight = runPromise;

    let outcome: BrowserScriptOutcome;
    try {
      outcome = await runPromise;
    } finally {
      active.lastUsedAt = Date.now();
      params.signal?.removeEventListener('abort', onCallerAbort);
      if (active.inflight === runPromise) active.inflight = undefined;
      if (active.activeAbort === runAbort) active.activeAbort = undefined;
    }

    if (outcome.requestedClose) {
      await this.closeTaskSession(conversationId);
      return {
        ...outcome,
        sessionId: active.sessionId,
        backendKind: active.unified.backendKind,
      };
    }

    if (!active.controller.isClosed && this.sessions.get(conversationId) === active) {
      const url = outcome.url ?? active.controller.safePageUrl();
      const title = outcome.title ?? await active.controller.safePageTitle();
      this.options.liveSink?.setSource(conversationId, {
        browserSessionId: active.sessionId,
        handle: active.liveHandle,
        url,
        title,
        driver: toActivityDriver(active.unified.backendKind),
      });

      if (outcome.takeover) {
        this.options.liveSink?.notifyNeedsUser?.(conversationId);
        if (active.unified.hasNativeWindow) {
          void active.unified.focusNativeWindow?.().catch(() => {});
        }
      }
    }

    return {
      ...outcome,
      sessionId: active.sessionId,
      backendKind: active.unified.backendKind,
    };
  }

  async closeTaskSession(conversationId: string): Promise<void> {
    const active = this.sessions.get(conversationId);
    if (!active) return;
    this.sessions.delete(conversationId);
    if (this.sessions.size === 0) {
      this.stopIdleReaper();
    }
    active.controller.markClosed();
    active.engine.clearState();
    this.uploadStaging.clearTaskUploads(conversationId);
    try {
      expireBrowserInputFormsForConversation(conversationId, 'stale');
    } catch {
      // Best-effort cleanup when DB is closed during shutdown.
    }
    this.options.liveSink?.clearSource(conversationId);
    await active.liveHandle.dispose().catch(() => {});
    await active.unified.close().catch(() => {});
  }

  private resolveIdleTimeoutMs(): number {
    const cloudDefaultMs = 180_000;
    const defaultMs = isCloudCellMode() ? cloudDefaultMs : 900_000;
    try {
      const configured = this.options.getConfig().limits?.sessionTimeoutMs;
      if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
        // In Cloud Cell mode, tighten the schema default (900s) to 180s to reclaim Chromium RAM promptly.
        if (isCloudCellMode() && configured === 900_000) return cloudDefaultMs;
        return configured;
      }
    } catch {
      // Fallback to default timeout if config is temporarily unavailable.
    }
    return defaultMs;
  }

  /** Reap idle browser sessions exceeding `config.limits.sessionTimeoutMs` (180s default in Cloud Cell mode). */
  async reapIdleSessions(now = Date.now()): Promise<string[]> {
    const timeoutMs = this.resolveIdleTimeoutMs();

    const expired: string[] = [];
    for (const [conversationId, entry] of this.sessions.entries()) {
      if (entry.pinned || entry.humanControlled || entry.inflight) continue;
      if (getActiveBrowserInputForm(conversationId)) continue;
      if (now - entry.lastUsedAt >= timeoutMs) {
        expired.push(conversationId);
      }
    }
    if (expired.length > 0) {
      await Promise.all(expired.map((id) => this.closeTaskSession(id)));
    }
    return expired;
  }

  async shutdown(): Promise<void> {
    this.stopIdleReaper();
    if (this.pendingLaunches.size > 0) {
      await Promise.allSettled([...this.pendingLaunches.values()]);
    }
    await Promise.all([...this.sessions.keys()].map((id) => this.closeTaskSession(id)));
    await shutdownAllManagedChrome().catch(() => {});
  }

  private ensureIdleReaper(): void {
    if (this.idleSweepTimer) return;
    let intervalMs = this.options.idleSweepIntervalMs;
    if (intervalMs === undefined) {
      const timeoutMs = this.resolveIdleTimeoutMs();
      intervalMs = Math.min(30_000, Math.max(5_000, Math.floor(timeoutMs / 4)));
    }
    this.idleSweepTimer = setInterval(() => {
      void this.reapIdleSessions();
    }, intervalMs);
    this.idleSweepTimer.unref?.();
  }

  private stopIdleReaper(): void {
    if (!this.idleSweepTimer) return;
    clearInterval(this.idleSweepTimer);
    this.idleSweepTimer = null;
  }

  private async ensureSession(
    conversationId: string,
    requestedTarget?: BrowserPreferredTarget,
  ): Promise<ActiveManagedSession> {
    const desired = requestedTarget && requestedTarget !== 'auto' ? requestedTarget : undefined;
    while (true) {
      const pending = this.pendingLaunches.get(conversationId);
      if (pending) {
        await pending.catch(() => {});
        continue;
      }

      const existing = this.sessions.get(conversationId);
      if (existing) {
        const browserConnected = typeof existing.unified.browser.isConnected === 'function'
          ? existing.unified.browser.isConnected()
          : true;
        const alive = !existing.controller.isClosed
          && browserConnected
          && !existing.controller.page.isClosed();
        if (!alive) {
          await this.closeTaskSession(conversationId).catch(() => {});
          continue;
        }
        if (desired) {
          if (existing.targetGroup === 'cdp') {
            throw new Error('Close the current CDP browser session before changing browser targets.');
          }
          if (desired === 'builtin' && existing.targetGroup === 'chrome') {
            throw new Error('Release the active Chrome binding or session before switching to the built-in browser.');
          }
          if (desired === 'chrome' && existing.targetGroup === 'builtin') {
            throw new Error('Close the built-in session before switching to Chrome.');
          }
        }
        return existing;
      }

      const launchTask = this.launchNewSession(conversationId, desired).finally(() => {
        if (this.pendingLaunches.get(conversationId) === launchTask) {
          this.pendingLaunches.delete(conversationId);
        }
      });
      this.pendingLaunches.set(conversationId, launchTask);
      return launchTask;
    }
  }

  private async launchNewSession(
    conversationId: string,
    desired?: Exclude<BrowserPreferredTarget, 'auto'>,
  ): Promise<ActiveManagedSession> {
    const binding = this.readTabBinding(conversationId);
    if (binding && desired === 'builtin') {
      throw new Error('Release the active Chrome binding or session before switching to the built-in browser.');
    }

    const sessionId = `bs_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const config = this.options.getConfig();
    const unified = await launchUnifiedPlaywrightSession({
      sessionId,
      conversationId,
      config,
      endpointTools: this.options.endpointTools,
      browserTarget: desired,
      attachedTab: binding
        ? {
            endpointId: binding.endpointId,
            tabId: binding.tabId,
            origin: binding.urlOrigin,
            readOnly: binding.mode !== 'act',
          }
        : undefined,
      desktopFillSecret: this.options.desktopFillSecret,
      navigationOrigin: this.options.navigationOrigin,
    });

    let controller!: GuardedPageController;
    const liveHandle = new PlaywrightLiveHandle(sessionId, {
      getPage: () => controller.page,
      getTabs: () => controller.getTabsSummary(),
      getActiveTabId: () => controller.getActiveTabId(),
      switchTab: (tabId) => controller.switchTabById(tabId),
      closeTab: (tabId) => controller.closeTabById(tabId),
      createTab: async (url) => { await controller.createNewTab(url); },
      createWebRtcPublisher: unified.backendKind === 'playwright'
        || (unified.backendKind === 'managed_chrome' && !unified.hasNativeWindow)
        ? (ice, callbacks) => createChromiumWebRtcPublisher(unified.browser, ice, callbacks, {
            registerLoopbackPort: unified.registerInternalLoopbackPort,
          })
        : undefined,
      screencastOptions: unified.driverKind === 'extension'
        ? { quality: 55, everyNthFrame: 2 }
        : undefined,
      fillCredentials: unified.fillCredentials,
      fillTotpCode: unified.fillTotpCode,
      hasNativeWindow: unified.hasNativeWindow,
      focusNativeWindow: unified.focusNativeWindow,
    });

    try {
      controller = new GuardedPageController({
        taskKey: conversationId,
        sessionId,
        driverKind: unified.driverKind,
        nativeSubresourceGuard: unified.nativeSubresourceGuard,
        context: unified.context,
        initialPage: unified.initialPage,
        config,
        liveHandle,
        hostFacts: this.hostFacts,
        vault: this.options.getVault?.(),
        uploadStaging: this.uploadStaging,
        allowedUploadRoots: this.options.allowedUploadRoots?.(),
        navigationOrigin: this.options.navigationOrigin,
        getControlEpoch: () => this.sessions.get(conversationId)?.controlEpoch ?? this.options.liveSink?.getControlEpoch?.(conversationId) ?? 0,
        requestApproval: this.options.requestApproval
          ? (approval) => this.options.requestApproval!(conversationId, approval)
          : undefined,
        requestCrossDomainApproval: this.options.requestCrossDomainApproval
          ? (fromOrigin, toUrl) => this.options.requestCrossDomainApproval!(conversationId, fromOrigin, toUrl)
          : undefined,
        attachedTabConstraint: binding
          ? { readOnly: binding.mode !== 'act', allowedOrigin: binding.urlOrigin }
          : undefined,
        playbooks: this.options.playbooks ?? getSharedSitePlaybookStore(),
      });
      await controller.installRouteGuard();
    } catch (error) {
      controller?.markClosed();
      await liveHandle.dispose().catch(() => {});
      await unified.close().catch(() => {});
      throw error;
    }

    const entry: ActiveManagedSession = {
      sessionId,
      conversationId,
      targetGroup: targetGroupFor(unified.backendKind),
      unified,
      controller,
      liveHandle,
      engine: new BrowserCodeEngine(),
      lastUsedAt: Date.now(),
      pinned: false,
      humanControlled: false,
      controlEpoch: 0,
    };
    this.sessions.set(conversationId, entry);
    this.ensureIdleReaper();

    this.options.liveSink?.setSource(conversationId, {
      browserSessionId: sessionId,
      handle: liveHandle,
      url: controller.safePageUrl(),
      title: await controller.safePageTitle(),
      driver: toActivityDriver(unified.backendKind),
    });

    return entry;
  }

  private readTabBinding(conversationId: string) {
    if (!isXopcDatabaseOpen()) return undefined;
    return getBrowserTabBinding(conversationId);
  }

  private getAttachedBindingMode(conversationId: string): 'read' | 'act' | undefined {
    return this.readTabBinding(conversationId)?.mode;
  }
}

function targetGroupFor(kind: UnifiedBrowserBackendKind): 'builtin' | 'chrome' | 'cdp' {
  if (kind === 'chrome_extension' || kind === 'chrome_attached_tab' || kind === 'chrome_native_attach') return 'chrome';
  if (kind === 'cdp') return 'cdp';
  return 'builtin';
}

function toActivityDriver(kind: UnifiedBrowserBackendKind): BrowserActivityDriver {
  if (kind === 'chrome_extension' || kind === 'chrome_attached_tab') return 'extension';
  if (kind === 'chrome_native_attach' || kind === 'cdp') return 'cdp';
  if (kind === 'electron_managed') return 'desktop';
  return 'playwright';
}

function profileFromBackendKind(
  kind: UnifiedBrowserBackendKind,
  attachedMode?: 'read' | 'act',
): BrowserRuntimeProfile {
  if (kind === 'chrome_attached_tab') {
    return resolveBrowserRuntimeProfile({
      target: { kind: 'attached_tab', bindingId: 'active' },
      attachedMode,
    });
  }
  if (kind === 'chrome_extension') {
    return resolveBrowserRuntimeProfile({ driverKind: 'extension' });
  }
  if (kind === 'chrome_native_attach') {
    return resolveBrowserRuntimeProfile({ configuredDriver: 'chrome_attach', activityDriver: 'cdp' });
  }
  if (kind === 'electron_managed') {
    return resolveBrowserRuntimeProfile({ driverKind: 'desktop', isElectronManaged: true });
  }
  if (kind === 'cdp') {
    return resolveBrowserRuntimeProfile({ configuredDriver: 'cdp', activityDriver: 'cdp' });
  }
  return resolveBrowserRuntimeProfile({ driverKind: 'playwright' });
}
