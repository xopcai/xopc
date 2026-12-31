import { createHash } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import type { BrowserContext, CDPSession, ElementHandle, FrameLocator, Locator, Page, Response, Route } from 'playwright-core';
import { redactBrowserUrl, type ManagedBrowserTabSummary } from '@xopcai/browser-control-contract';

import type { Config } from '../../config/schema.js';
import type { BrowserActionApproval, BrowserApprovalOutcome, NormalizedViewportRect } from '../browser-approval.js';
import type { BrowserHostFactsLedger } from '../host-facts.js';
import {
  BrowserProtectedState,
  BrowserWriteGuard,
  isBufferableNetworkResponse,
  redactSensitiveNetworkPayload,
} from '../protected-state.js';
import { browserDelegateContext } from '../subagent-registry.js';
import type { BrowserAssistanceCategory, BrowserLoginFormHints } from '../takeover-detection.js';
import {
  assertBrowserUrlAllowed,
  checkPostRedirectUrl,
  evaluateDomainPolicy,
  isProtectedPaymentUrl,
} from '../url-policy.js';
import { isSensitiveUploadPath, type BrowserUploadStaging } from '../upload-staging.js';
import type { BrowserVaultService } from '../vault/browser-vault.js';
import {
  isPlaybookDrifted,
  toPlaybookSummary,
  type SitePlaybookStore,
} from '../playbooks/playbook-store.js';
import {
  BROWSER_RUNTIME_GUARD_INIT_SCRIPT,
  computeBrowserActionDelta,
  maskPasswordBulletsInAriaSnapshot,
  probe404SignInPrompt,
  readPageRuntimeGuardState,
  type ActionDeltaBaseline,
  type BrowserActionDelta,
  type CapturedBrowserDialog,
} from './action-delta.js';
import {
  captureSomScreenshot,
  observePage,
  resolveElementRefHandle,
  type ObservedElement,
} from './page-observer.js';
import type { PlaywrightLiveHandle } from './playwright-live-handle.js';
import {
  PageSecureFormManager,
  type SecureFormFillRequest,
  type SecureFormFillResult,
  type SecureFormInspectResult,
  type SecureFormVerifyResult,
} from './secure-form.js';
import type { BrowserRpcRequest, BrowserRpcResponse, LocatorStep, SerializedDate, SerializedRegExp } from './sandbox-prelude.js';
import {
  EVAL_WRITE_GUARD_OK_KEY,
  EVAL_WRITE_GUARD_VIOLATION_KEY,
  sanitizeBrowserStatusText,
  wrapEvaluateWithWriteGuard,
  type EvaluateWriteGuardViolation,
} from './script-diagnostics.js';
import {
  captureBoundedJpegScreenshot,
  checkSensitiveScreenshotUrl,
  DEFAULT_SAVED_SCREENSHOT_TIMEOUT_MS,
  inspectSensitiveDomForScreenshot,
  MAX_SAVED_SCREENSHOTS_PER_RUN,
  MAX_SAVED_SCREENSHOTS_PER_SCRIPT,
  persistSavedBrowserScreenshot,
  sanitizeScreenshotLabel,
  withTemporaryScreenshotRedactionMask,
} from './screenshot-guard.js';
import { PageInflightTracker, waitForPageSettled } from './smart-settle.js';

const MAX_NETWORK_LOG = 100;
const MAX_BUFFERED_RESPONSE_REFS = 40;
const MAX_NETWORK_BODY_BYTES = 256 * 1024;
const MAX_SNAPSHOT_CHARS = 24_000;
const MAX_EVAL_RESULT_CHARS = 32_000;
const STATUS_REPORT_MIN_INTERVAL_MS = 500;
const STATUS_REPORT_MAX_EMITS_PER_SCRIPT = 20;
const MUTATING_RPC_OPS = new Set([
  'locator.click',
  'locator.dblclick',
  'locator.fill',
  'locator.pressSequentially',
  'locator.press',
  'locator.selectOption',
  'locator.check',
  'locator.uncheck',
  'locator.setInputFiles',
  'ref.click',
  'ref.dblclick',
  'ref.fill',
  'ref.press',
  'ref.selectOption',
  'ref.check',
  'ref.uncheck',
  'ref.setInputFiles',
  'mouse.click',
  'mouse.down',
  'mouse.up',
  'keyboard.press',
  'keyboard.type',
  'vault.fill',
  'vault.fillTotp',
]);
const CONSEQUENTIAL_TEXT_RE = /\b(submit|confirm|send|publish|post|delete|remove|destroy|purchase|buy|pay|checkout|order|transfer|wire|place order|sign out|revoke|approve|reject|merge|deploy)\b|提交|确认|发送|发布|删除|移除|购买|支付|下单|结算|转账|撤销|批准|审批|合并|部署/i;
const PAYMENT_TEXT_RE = /\b(pay now|place order|complete purchase|authorize payment|confirm payment|checkout|wire transfer)\b|立即支付|确认支付|提交订单|确认付款|立即付款|去结算/i;

export interface GuardedNetworkEntry {
  url: string;
  method: string;
  status?: number;
  resourceType: string;
  contentType?: string;
  bodyPreview?: string;
  failed?: boolean;
  timestamp: number;
}

interface InternalNetworkEntry extends GuardedNetworkEntry {
  rawResponse?: Response;
  rawContentType?: string;
  bodyHydrated?: boolean;
}

export interface BrowserTakeoverRequest {
  category: BrowserAssistanceCategory;
  reason: string;
  url: string;
  title: string;
  formHints?: BrowserLoginFormHints;
}

export interface GuardedPageOptions {
  taskKey: string;
  sessionId: string;
  driverKind: 'playwright' | 'extension' | 'desktop';
  context: BrowserContext;
  initialPage: Page;
  config: Config['browser'];
  liveHandle: PlaywrightLiveHandle;
  hostFacts?: BrowserHostFactsLedger;
  vault?: BrowserVaultService;
  uploadStaging?: BrowserUploadStaging;
  allowedUploadRoots?: string[];
  navigationOrigin?: string;
  getControlEpoch?: () => number;
  requestApproval?: (approval: BrowserActionApproval) => Promise<boolean | BrowserApprovalOutcome>;
  requestCrossDomainApproval?: (fromOrigin: string, toUrl: string) => Promise<boolean | BrowserApprovalOutcome>;
  attachedTabConstraint?: {
    readOnly?: boolean;
    allowedOrigin?: string;
  };
  /**
   * When true, subresource SSRF/origin protection is enforced natively outside
   * Playwright (e.g. `ManagedChromeNetworkGuardProxy` or Electron `session.webRequest`),
   * so `installRouteGuard` uses a dedicated Document-only secondary CDP Fetch session
   * instead of wildcard `context.route`, preserving Chromium HTTP cache and full `networkLog()`.
   */
  nativeSubresourceGuard?: boolean;
  /** Optional Site Playbook store for procedural site memory and self-healing recipes. */
  playbooks?: SitePlaybookStore;
  /** Invoked once when the last tracked page in this controller closes out-of-band. */
  onAllPagesClosed?: () => void;
}

export class GuardedBrowserInterrupt extends Error {
  constructor(
    readonly code:
      | 'TAKEOVER_REQUIRED'
      | 'APPROVAL_WAITING'
      | 'BLOCKED_URL'
      | 'POLICY_REQUIRES_USER'
      | 'WRITE_GUARD_BLOCKED'
      | 'ABORTED',
    message: string,
    readonly takeover?: BrowserTakeoverRequest,
  ) {
    super(message);
    this.name = 'GuardedBrowserInterrupt';
  }
}

function isSerializedRegExp(value: unknown): value is SerializedRegExp {
  return Boolean(
    value
    && typeof value === 'object'
    && typeof (value as SerializedRegExp).__re === 'string'
    && typeof (value as SerializedRegExp).flags === 'string',
  );
}

function isSerializedDate(value: unknown): value is SerializedDate {
  return Boolean(
    value
    && typeof value === 'object'
    && Object.keys(value as Record<string, unknown>).length === 1
    && typeof (value as SerializedDate).__date === 'number',
  );
}

function deserializeArgs(value: unknown): unknown {
  if (isSerializedRegExp(value)) {
    return new RegExp(value.__re, value.flags);
  }
  if (isSerializedDate(value)) {
    return new Date(value.__date);
  }
  if (Array.isArray(value)) return value.map(deserializeArgs);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = deserializeArgs(item);
    }
    return out;
  }
  return value;
}

function normalizeRect(
  box: { x: number; y: number; width: number; height: number } | null,
  viewport: { width: number; height: number },
): NormalizedViewportRect | undefined {
  if (!box || viewport.width <= 0 || viewport.height <= 0) return undefined;
  return {
    x: Math.max(0, Math.min(1, box.x / viewport.width)),
    y: Math.max(0, Math.min(1, box.y / viewport.height)),
    width: Math.max(0, Math.min(1, box.width / viewport.width)),
    height: Math.max(0, Math.min(1, box.height / viewport.height)),
  };
}

function safeOrigin(rawUrl: string): string | undefined {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // Ignore non-HTTP URLs (about:blank, etc.).
  }
  return undefined;
}

function isHostPrivateAllowed(rawUrl: string, allowedPrivateHosts: string[]): boolean {
  if (!allowedPrivateHosts.length) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return allowedPrivateHosts.includes(host);
  } catch {
    return false;
  }
}

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function isNonNetworkUrl(rawUrl: string): boolean {
  return rawUrl === 'about:blank'
    || rawUrl.startsWith('data:')
    || rawUrl.startsWith('blob:')
    || rawUrl.startsWith('javascript:');
}

/**
 * Host-side Guarded Playwright execution controller.
 *
 * Translates pure JSON-RPC requests from the QuickJS-WASM sandbox into guarded
 * Playwright operations while enforcing URL/SSRF/payment routes, controlEpoch,
 * upload/consequential approvals, zero-plaintext Vault injection, calm vector
 * overlays, and objective `BrowserHostFactsLedger` recording.
 */
export class GuardedPageController {
  private activePage: Page;
  private readonly pages = new Map<string, Page>();
  private readonly pageIds = new WeakMap<Page, string>();
  private readonly tabOpeners = new WeakMap<Page, string>();
  private nextTabCounter = 1;
  private readonly networkLog: InternalNetworkEntry[] = [];
  private networkSeq = 0;
  private readonly capturedDialogs: CapturedBrowserDialog[] = [];
  private dialogSeq = 0;
  private readonly capturedConsoleErrors: string[] = [];
  private consoleErrorSeq = 0;
  private readonly capturedDownloads: string[] = [];
  private downloadSeq = 0;
  private blockedFileChooserSeq = 0;
  private activeUploadFileChooserCount = 0;
  private readonly mainDocHttpStatus = new WeakMap<Page, number>();
  private readonly inflightTracker = new PageInflightTracker();
  private lastObservedElements: ObservedElement[] = [];
  private bufferedResponseRefs = 0;
  private routeInstalled = false;
  private usingDocumentCdpGuard = false;
  private readonly documentGuardSessions = new WeakMap<Page, CDPSession>();
  private readonly documentGuardPending = new WeakMap<Page, Promise<void>>();
  private closed = false;
  private activeOrigin: string | undefined;
  private approvedNavigationOrigins = new Set<string>();
  private readonly protectedStates = new WeakMap<Page, BrowserProtectedState>();
  private readonly writeGuard = new BrowserWriteGuard();
  private readonly secureForms = new PageSecureFormManager();

  // Per-script execution state (set for the duration of one `executeScript` call).
  private currentAbort?: AbortController;
  private currentStartEpoch = 0;
  private pendingInterrupt?: GuardedBrowserInterrupt;
  private requestedClose = false;
  private scriptBaseline?: ActionDeltaBaseline;
  private hadMutatingAction = false;
  private currentOnStatus?: (activityText: string) => void;
  private statusEmitCount = 0;
  private lastStatusEmitAtMs = 0;
  private savedScreenshotsInScript = 0;
  private savedScreenshotsInRun = 0;

  private readonly onContextPage = (page: Page) => {
    this.registerPage(page);
  };

  constructor(private readonly options: GuardedPageOptions) {
    this.activePage = options.initialPage;
    this.registerPage(options.initialPage);
    this.activeOrigin = safeOrigin(this.safePageUrl());

    options.context.on('page', this.onContextPage);
  }

  get page(): Page {
    return this.activePage;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  isFormProtected(): boolean {
    return this.getProtectedState().isActive(this.safePageUrl());
  }

  private getProtectedState(page: Page = this.activePage): BrowserProtectedState {
    let state = this.protectedStates.get(page);
    if (!state) {
      state = new BrowserProtectedState();
      this.protectedStates.set(page, state);
    }
    return state;
  }

  /** Engage Protected State on the active document after external/assistance secret injection. */
  markProtectedValues(values: readonly string[]): void {
    this.getProtectedState().enter(this.safePageUrl(), values);
  }

  inspectSecureForm(params: { refs: readonly string[]; submitRef?: string }): Promise<SecureFormInspectResult> {
    return this.secureForms.inspect(this.activePage, params);
  }

  verifySecureForm(fillToken: string): Promise<SecureFormVerifyResult> {
    return this.secureForms.verify(this.activePage, fillToken);
  }

  fillSecureForm(req: SecureFormFillRequest): Promise<SecureFormFillResult> {
    return this.secureForms.fill(this.activePage, req, {
      onEnterProtectedState: (values) => {
        this.markProtectedValues(values);
      },
    });
  }

  private normalizeApprovalOutcome(res: boolean | BrowserApprovalOutcome): BrowserApprovalOutcome {
    if (res === true || res === 'approved') return 'approved';
    if (res === 'waiting') return 'waiting';
    return 'denied';
  }

  isProtected(): boolean {
    return this.getProtectedState().isActive(this.safePageUrl());
  }

  getActiveTabId(): string | undefined {
    return this.pageIds.get(this.activePage);
  }

  getTabsSummary(): ManagedBrowserTabSummary[] {
    const activeId = this.getActiveTabId();
    const out: ManagedBrowserTabSummary[] = [];
    for (const [tabId, page] of this.pages.entries()) {
      if (page.isClosed()) continue;
      const openerTabId = this.tabOpeners.get(page);
      out.push({
        id: tabId,
        url: redactBrowserUrl(this.safePageUrl(page)),
        title: '',
        active: tabId === activeId,
        ...(openerTabId && this.pages.has(openerTabId) ? { openerTabId } : {}),
      });
    }
    return out;
  }

  async installRouteGuard(): Promise<void> {
    if (this.routeInstalled) return;
    this.routeInstalled = true;

    // Suppress native print dialogs & track WebAuthn/Passkey prompts across all frames/navigations.
    await raceWithTimeout(
      this.options.context.addInitScript(BROWSER_RUNTIME_GUARD_INIT_SCRIPT),
      5_000,
      'context.addInitScript',
    ).catch(() => {});
    await Promise.all(
      [...this.pages.values()].map((page) =>
        page.isClosed()
          ? Promise.resolve()
          : raceWithTimeout(
              page.evaluate(BROWSER_RUNTIME_GUARD_INIT_SCRIPT),
              5_000,
              'page.evaluate(runtimeGuard)',
            ).catch(() => {}),
      ),
    );

    // When native subresource protection is active (Managed Real Chrome's local
    // zero-MITM NetworkGuardProxy or Electron's native session.webRequest), use
    // a dedicated Document-only CDP Fetch session instead of Playwright's
    // `context.route('**/*')`, which otherwise disables Chromium's HTTP cache
    // (`Network.setCacheDisabled(true)`) and pauses every subresource.
    const useDocumentCdpGuard = (this.options.nativeSubresourceGuard ?? this.options.driverKind === 'desktop')
      && typeof this.options.context.newCDPSession === 'function';
    if (useDocumentCdpGuard) {
      try {
        this.usingDocumentCdpGuard = true;
        await Promise.all(
          [...this.pages.values()].map((page) =>
            raceWithTimeout(this.attachDocumentCdpGuard(page), 5_000, 'attachDocumentCdpGuard'),
          ),
        );
        return;
      } catch {
        this.usingDocumentCdpGuard = false;
        for (const page of this.pages.values()) {
          const cdp = this.documentGuardSessions.get(page);
          if (cdp) {
            this.documentGuardSessions.delete(page);
            void cdp.detach().catch(() => {});
          }
        }
        // Fall back to Playwright context.route if the context cannot open a CDP session.
      }
    }

    await raceWithTimeout(
      this.options.context.route('**/*', async (route: Route) => {
        const req = route.request();
        const rawUrl = req.url();
        let isTopLevelNavigation = false;
        if (req.isNavigationRequest()) {
          try {
            isTopLevelNavigation = req.frame().parentFrame() === null;
          } catch {
            // Popup/new-tab navigation requests can fire before Playwright binds the new Frame.
            isTopLevelNavigation = true;
          }
        }
        const allowed = await this.evaluateInterceptedRequest(rawUrl, isTopLevelNavigation);
        if (!allowed) {
          await route.abort('blockedbyclient').catch(() => {});
          return;
        }
        await route.continue().catch(() => {});
      }),
      10_000,
      'context.route',
    );
  }

  private async evaluateInterceptedRequest(rawUrl: string, isTopLevelNavigation: boolean): Promise<boolean> {
    if (isNonNetworkUrl(rawUrl)) {
      return true;
    }
    if (this.options.navigationOrigin && safeOrigin(rawUrl) !== this.options.navigationOrigin) {
      this.recordBlocked('route', 'BLOCKED_URL', 'Request outside the permitted origin', rawUrl);
      return false;
    }
    const privateHostAllowed = isHostPrivateAllowed(rawUrl, this.options.config.security.allowedPrivateHosts);
    try {
      assertBrowserUrlAllowed(rawUrl, { privateHostAllowed });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Blocked URL';
      this.recordBlocked('route', 'BLOCKED_URL', message, rawUrl);
      return false;
    }

    if (isTopLevelNavigation) {
      if (this.options.attachedTabConstraint?.allowedOrigin) {
        const targetOrigin = safeOrigin(rawUrl);
        if (targetOrigin && targetOrigin !== this.options.attachedTabConstraint.allowedOrigin) {
          const msg = `Navigation outside attached tab origin (${this.options.attachedTabConstraint.allowedOrigin}) is blocked.`;
          this.recordBlocked('route', 'BLOCKED_URL', msg, rawUrl);
          return false;
        }
      }

      const decision = evaluateDomainPolicy(rawUrl, this.options.config.security.domainPolicy);
      if (decision.decision === 'deny') {
        this.recordBlocked('route', decision.code, decision.reason, rawUrl);
        if (decision.code === 'POLICY_REQUIRES_USER') {
          this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
            'POLICY_REQUIRES_USER',
            decision.reason,
            {
              category: isProtectedPaymentUrl(rawUrl) ? 'payment' : 'other',
              reason: decision.reason,
              url: redactBrowserUrl(rawUrl),
              title: await this.safePageTitle(),
            },
          ));
        }
        return false;
      }

      const nextOrigin = safeOrigin(rawUrl);
      if (this.activeOrigin && nextOrigin && nextOrigin !== this.activeOrigin && !this.approvedNavigationOrigins.has(nextOrigin)) {
        const policy = this.options.config.security.crossDomainNavigation;
        if (policy === 'deny') {
          const msg = `Cross-domain navigation from ${this.activeOrigin} to ${nextOrigin} is denied by browser security policy.`;
          this.recordBlocked('route', 'BLOCKED_URL', msg, rawUrl);
          return false;
        }
        if (policy === 'ask' && this.options.requestCrossDomainApproval) {
          const decision = this.normalizeApprovalOutcome(
            await this.options.requestCrossDomainApproval(this.activeOrigin, redactBrowserUrl(rawUrl)),
          );
          if (decision === 'waiting') {
            this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
              'APPROVAL_WAITING',
              `Waiting for user approval to open ${nextOrigin}.`,
            ));
            return false;
          }
          if (decision !== 'approved') {
            this.recordBlocked('route', 'BLOCKED_URL', `Cross-domain navigation to ${nextOrigin} was denied by the user.`, rawUrl);
            return false;
          }
          this.options.uploadStaging?.clearTaskUploads(this.options.taskKey);
          this.activeOrigin = nextOrigin;
        }
      }
    }

    return true;
  }

  private async attachDocumentCdpGuard(page: Page): Promise<void> {
    if (this.closed || page.isClosed() || this.documentGuardSessions.has(page)) return;
    const inflight = this.documentGuardPending.get(page);
    if (inflight) return inflight;

    const task = (async () => {
      const cdp = await this.options.context.newCDPSession(page);
      this.documentGuardSessions.set(page, cdp);

      let mainFrameId: string | undefined;
      try {
        const tree = await cdp.send('Page.getFrameTree') as { frameTree?: { frame?: { id?: string } } };
        mainFrameId = tree?.frameTree?.frame?.id;
      } catch {
        // Fallback to treating paused Document requests as top-level if frame tree is unavailable.
      }

      cdp.on('Fetch.requestPaused', async (evt: {
        requestId: string;
        request?: { url?: string };
        frameId?: string;
        resourceType?: string;
      }) => {
        const rawUrl = evt.request?.url ?? '';
        const isTopLevel = !mainFrameId || !evt.frameId || evt.frameId === mainFrameId;
        let allowed = true;
        try {
          allowed = await this.evaluateInterceptedRequest(rawUrl, isTopLevel);
        } catch {
          allowed = false;
        }
        if (allowed) {
          await cdp.send('Fetch.continueRequest', { requestId: evt.requestId }).catch(() => {});
        } else {
          await cdp.send('Fetch.failRequest', { requestId: evt.requestId, errorReason: 'BlockedByClient' }).catch(() => {});
        }
      });

      await cdp.send('Fetch.enable', {
        patterns: [{ urlPattern: '*', resourceType: 'Document', requestStage: 'Request' }],
      });
      // Reuse the existing Document CDP session to keep hidden/background pages focused.
      await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});

      page.once('close', () => {
        this.documentGuardSessions.delete(page);
        void cdp.detach().catch(() => {});
      });
    })();

    this.documentGuardPending.set(page, task);
    try {
      await task;
    } finally {
      this.documentGuardPending.delete(page);
    }
  }

  /** Reset per-turn saved screenshot budget when a new agent turn starts. */
  resetSavedScreenshotQuota(): void {
    this.savedScreenshotsInRun = 0;
  }

  beginScriptExecution(
    abortController: AbortController,
    onStatus?: (activityText: string) => void,
  ): void {
    this.currentAbort = abortController;
    this.currentStartEpoch = this.options.getControlEpoch?.() ?? 0;
    this.pendingInterrupt = undefined;
    this.requestedClose = false;
    this.hadMutatingAction = false;
    this.currentOnStatus = onStatus;
    this.statusEmitCount = 0;
    this.lastStatusEmitAtMs = 0;
    this.savedScreenshotsInScript = 0;
    this.scriptBaseline = {
      url: this.safePageUrl(),
      tabCount: this.getTabsSummary().length,
      networkLogLen: this.networkSeq,
      dialogCount: this.dialogSeq,
      consoleErrorCount: this.consoleErrorSeq,
      downloadCount: this.downloadSeq,
      fileChooserCount: this.blockedFileChooserSeq,
    };
    this.options.liveHandle.emitOverlay({ phase: 'thinking', targetRect: null });
  }

  endScriptExecution(): {
    interrupt?: GuardedBrowserInterrupt;
    requestedClose: boolean;
    delta?: BrowserActionDelta;
    hadMutatingAction: boolean;
  } {
    const interrupt = this.pendingInterrupt;
    const requestedClose = this.requestedClose;
    const hadMutatingAction = this.hadMutatingAction;
    const baseline = this.scriptBaseline;
    let delta: BrowserActionDelta | undefined;
    if (baseline) {
      const addedNetworkCount = Math.max(0, this.networkSeq - baseline.networkLogLen);
      const recentNetworkEntries = addedNetworkCount > 0
        ? this.networkLog.slice(-Math.min(addedNetworkCount, this.networkLog.length))
        : [];
      const addedDialogCount = Math.max(0, this.dialogSeq - baseline.dialogCount);
      const recentDialogs = addedDialogCount > 0
        ? this.capturedDialogs.slice(-Math.min(addedDialogCount, this.capturedDialogs.length))
        : [];
      const addedConsoleErrors = Math.max(0, this.consoleErrorSeq - (baseline.consoleErrorCount ?? this.consoleErrorSeq));
      const rawConsoleErrors = addedConsoleErrors > 0
        ? this.capturedConsoleErrors.slice(-Math.min(addedConsoleErrors, this.capturedConsoleErrors.length))
        : [];
      const finalPageUrl = this.safePageUrl();
      const recentConsoleErrors = rawConsoleErrors.length > 0
        ? (this.getProtectedState().redactOutput(rawConsoleErrors, finalPageUrl) as string[])
        : [];
      const addedDownloads = Math.max(0, this.downloadSeq - (baseline.downloadCount ?? this.downloadSeq));
      const recentDownloads = addedDownloads > 0
        ? this.capturedDownloads.slice(-Math.min(addedDownloads, this.capturedDownloads.length))
        : [];
      const blockedFileChooserCount = Math.max(0, this.blockedFileChooserSeq - (baseline.fileChooserCount ?? this.blockedFileChooserSeq));
      const currentMainDocStatus = this.mainDocHttpStatus.get(this.activePage);
      delta = computeBrowserActionDelta({
        baseline,
        finalUrl: finalPageUrl,
        finalTabCount: this.getTabsSummary().length,
        mainDocHttpStatus: currentMainDocStatus,
        recentNetworkEntries,
        recentDialogs,
        recentConsoleErrors,
        recentDownloads,
        blockedFileChooserCount,
      });
      if (this.options.playbooks && delta.urlChanged) {
        const landedOrigin = safeOrigin(this.safePageUrl());
        if (landedOrigin) {
          try {
            const matched = this.options.playbooks.list(landedOrigin).slice(0, 3);
            if (matched.length > 0) {
              delta.availablePlaybooks = matched.map((p) => {
                const statusTag = isPlaybookDrifted(p) ? 'DRIFTED' : `v${p.version}, ok=${p.stats.successCount}`;
                return `"${p.name}" (id=${p.id}, ${statusTag})`;
              });
            }
          } catch {
            // Best-effort playbook surfacing.
          }
        }
      }
    }
    if (interrupt?.takeover) {
      this.options.liveHandle.emitOverlay({ phase: 'needs_user', label: interrupt.takeover.reason, targetRect: null });
    } else {
      this.options.liveHandle.emitOverlay({ phase: 'idle', targetRect: null });
    }
    this.currentAbort = undefined;
    this.pendingInterrupt = undefined;
    this.requestedClose = false;
    this.hadMutatingAction = false;
    this.currentOnStatus = undefined;
    this.scriptBaseline = undefined;
    return { interrupt, requestedClose, delta, hadMutatingAction };
  }

  /**
   * Best-effort async enrichment for HTTP 404 sign-in prompts, suppressed `window.print()`
   * calls, and pending WebAuthn/Passkey prompts (only probes runtime guard state after
   * mutating actions or navigations so read-only scripts incur zero extra CDP roundtrips).
   */
  async enrichDeltaAuthNotice(
    delta?: BrowserActionDelta,
    options?: { hadMutatingAction?: boolean },
  ): Promise<void> {
    if (!delta || this.closed || this.activePage.isClosed()) return;
    if (options?.hadMutatingAction || delta.urlChanged) {
      const guardState = await readPageRuntimeGuardState(this.activePage);
      if (guardState.blockedPrint) {
        delta.blockedPrint = guardState.blockedPrint;
      }
      if (guardState.passkeyRequest) {
        delta.passkeyRequest = guardState.passkeyRequest;
      }
    }
    if (delta.httpStatus === 404 && !delta.authNotice && !this.getProtectedState().isActive(this.safePageUrl())) {
      const showsSignIn = await probe404SignInPrompt(this.activePage);
      if (showsSignIn) {
        delta.authNotice = { kind: 'not-found-sign-in-prompt', httpStatus: 404 };
      }
    }
  }

  async switchTabById(tabId: string): Promise<void> {
    const target = this.pages.get(tabId);
    if (!target || target.isClosed()) throw new Error(`Tab not found: ${tabId}`);
    this.activePage = target;
    await target.bringToFront().catch(() => {});
    this.activeOrigin = safeOrigin(this.safePageUrl());
    void this.options.liveHandle.syncActivePage?.();
  }

  async closeTabById(tabId: string): Promise<void> {
    const target = this.pages.get(tabId);
    if (!target || target.isClosed()) return;
    const openerTabId = this.tabOpeners.get(target);
    await target.close().catch(() => {});
    this.pages.delete(tabId);
    if (this.activePage === target) {
      const openerPage = openerTabId ? this.pages.get(openerTabId) : undefined;
      const next = (openerPage && !openerPage.isClosed())
        ? openerPage
        : [...this.pages.values()].find((p) => !p.isClosed());
      if (next) {
        this.activePage = next;
        this.activeOrigin = safeOrigin(this.safePageUrl());
        void this.options.liveHandle.syncActivePage?.();
      }
    }
  }

  async navigateForRecovery(url: string): Promise<void> {
    await this.activePage.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    this.activeOrigin = safeOrigin(this.safePageUrl());
  }

  async createNewTab(url?: string): Promise<string> {
    if (this.options.attachedTabConstraint) {
      throw new Error('Cannot open new tabs while attached to a single user tab.');
    }
    const previousPage = this.activePage;
    const previousOrigin = this.activeOrigin;
    const page = await this.options.context.newPage();
    const tabId = this.registerPage(page);
    if (this.usingDocumentCdpGuard) {
      await this.attachDocumentCdpGuard(page).catch(() => {});
    }
    this.activePage = page;
    // Preserve `this.activeOrigin` across tab creation so `crossDomainNavigation`
    // and upload-staging cleanup remain enforced on the subsequent `guardedGoto`.
    if (url) {
      try {
        await this.guardedGoto(url);
      } catch (error) {
        await page.close().catch(() => {});
        this.pages.delete(tabId);
        if (!previousPage.isClosed()) {
          this.activePage = previousPage;
          this.activeOrigin = previousOrigin;
        }
        throw error;
      }
    }
    void this.options.liveHandle.syncActivePage?.();
    return tabId;
  }

  async handleRpc(req: BrowserRpcRequest): Promise<BrowserRpcResponse> {
    this.assertActiveAndEpoch();
    const args = (req.args ? deserializeArgs(req.args) : {}) as Record<string, unknown>;
    const op = req.op;
    const result = await this.dispatchRpc(op, req, args);
    if (MUTATING_RPC_OPS.has(op)) {
      this.hadMutatingAction = true;
    }
    return result;
  }

  private async dispatchRpc(
    op: string,
    req: BrowserRpcRequest,
    args: Record<string, unknown>,
  ): Promise<BrowserRpcResponse> {
    const maxTimeout = this.options.config.limits.actionTimeoutMs;
    const timeoutMs = typeof args.timeout === 'number' && Number.isFinite(args.timeout) && args.timeout > 0
      ? Math.min(args.timeout, maxTimeout)
      : maxTimeout;

    switch (op) {
      case 'page.title':
        return this.ok(await this.safePageTitle());

      case 'page.goto': {
        this.assertWritable('navigate');
        const url = String(args.url ?? '');
        await this.guardedGoto(url, {
          waitUntil: (args.waitUntil as 'load' | 'domcontentloaded' | 'networkidle' | 'commit' | undefined) ?? 'domcontentloaded',
          timeout: timeoutMs,
        });
        const finalUrl = redactBrowserUrl(this.safePageUrl());
        const title = await this.safePageTitle();
        this.recordSuccess('navigate', 'read', finalUrl, title);
        return this.ok({ url: finalUrl, title });
      }

      case 'page.reload':
        this.assertWritable('reload');
        await this.activePage.reload({ timeout: timeoutMs, waitUntil: 'domcontentloaded' });
        await this.verifyPostActionUrl();
        {
          const finalUrl = redactBrowserUrl(this.safePageUrl());
          const title = await this.safePageTitle();
          this.recordSuccess('history', 'read', finalUrl, title);
          return this.ok({ url: finalUrl, title });
        }

      case 'page.goBack':
        this.assertWritable('goBack');
        await this.activePage.goBack({ timeout: timeoutMs, waitUntil: 'domcontentloaded' });
        await this.verifyPostActionUrl();
        {
          const finalUrl = redactBrowserUrl(this.safePageUrl());
          const title = await this.safePageTitle();
          this.recordSuccess('history', 'read', finalUrl, title);
          return this.ok({ url: finalUrl, title });
        }

      case 'page.goForward':
        this.assertWritable('goForward');
        await this.activePage.goForward({ timeout: timeoutMs, waitUntil: 'domcontentloaded' });
        await this.verifyPostActionUrl();
        {
          const finalUrl = redactBrowserUrl(this.safePageUrl());
          const title = await this.safePageTitle();
          this.recordSuccess('history', 'read', finalUrl, title);
          return this.ok({ url: finalUrl, title });
        }

      case 'page.waitForTimeout': {
        const ms = Math.max(0, Math.min(15_000, Number(args.timeout ?? 500)));
        await this.activePage.waitForTimeout(ms);
        this.assertActiveAndEpoch();
        return this.ok(true);
      }

      case 'page.waitForSettled': {
        const settled = await waitForPageSettled(this.activePage, this.inflightTracker, {
          quietMs: typeof args.quietMs === 'number' ? args.quietMs : undefined,
          timeoutMs: typeof args.timeoutMs === 'number' ? args.timeoutMs : undefined,
        });
        this.assertActiveAndEpoch();
        return this.ok(settled);
      }

      case 'page.waitForLoadState': {
        const state = (args.state as 'load' | 'domcontentloaded' | 'networkidle' | undefined) ?? 'domcontentloaded';
        await this.activePage.waitForLoadState(state, { timeout: timeoutMs });
        return this.ok(true);
      }

      case 'page.waitForURL': {
        const pattern = args.url as string | RegExp;
        await this.activePage.waitForURL(pattern, { timeout: timeoutMs });
        return this.ok(redactBrowserUrl(this.safePageUrl()));
      }

      case 'page.waitForSelector': {
        const selector = String(args.selector ?? '');
        this.getProtectedState().assertCommandAllowed('page.waitForSelector', this.safePageUrl(), [selector]);
        await this.activePage.waitForSelector(selector, {
          state: args.state as 'attached' | 'detached' | 'visible' | 'hidden' | undefined,
          timeout: timeoutMs,
        });
        return this.ok(true);
      }

      case 'page.observe': {
        const maxNodes = typeof args.maxNodes === 'number'
          ? args.maxNodes
          : this.options.config.observation?.maxNodes ?? 180;
        const includeOffscreen = args.includeOffscreen !== false;
        const obs = await observePage(this.activePage, {
          epoch: this.secureForms.nextObservationEpoch(this.activePage),
          maxNodes,
          includeOffscreen,
          maxSummaryChars: this.maxSnapshotChars(),
        });
        this.lastObservedElements = obs.elements;
        const currentUrl = redactBrowserUrl(this.safePageUrl());
        this.recordSuccess('observe', 'read', currentUrl, obs.title);

        const wantSom = args.som === true
          || (args.som === 'auto' && this.shouldAutoCaptureSom());
        let image: { data: string; mimeType: string } | undefined;
        if (wantSom) {
          if (args.som === true) {
            this.getProtectedState().assertCommandAllowed('page.screenshot', this.safePageUrl());
          }
          if (!this.getProtectedState().isActive(this.safePageUrl())) {
            const quality = this.options.driverKind === 'extension' ? 60 : 75;
            const buf = await captureSomScreenshot(this.activePage, obs.elements, {
              quality,
              fullPage: Boolean(args.fullPage),
              timeout: timeoutMs,
            });
            image = { data: buf.toString('base64'), mimeType: 'image/jpeg' };
          }
        }
        const safeObs = this.getProtectedState().redactOutput(obs, this.safePageUrl());
        return {
          value: safeObs,
          url: currentUrl,
          ...(image ? { image } : {}),
        };
      }

      case 'page.ariaSnapshot': {
        const snap = await this.activePage.locator('body').ariaSnapshot({ timeout: timeoutMs });
        return this.ok(truncateText(maskPasswordBulletsInAriaSnapshot(snap), this.maxSnapshotChars()));
      }

      case 'page.screenshot': {
        const rawUrl = this.safePageUrl();
        this.getProtectedState().assertCommandAllowed('page.screenshot', rawUrl);
        if ('path' in args && args.path !== undefined) {
          throw new Error('page.screenshot() does not accept a file path. Use page.screenshot({ save: true, label: "..." }) to persist a keyframe screenshot safely.');
        }

        const shouldSave = args.save === true;
        const fullPage = Boolean(args.fullPage);
        // Extension relay shares a 256 KiB Realtime WS frame ceiling; use lower JPEG quality there.
        const quality = this.options.driverKind === 'extension' ? 60 : 75;
        const currentUrl = redactBrowserUrl(rawUrl);

        if (shouldSave) {
          if (this.savedScreenshotsInScript >= MAX_SAVED_SCREENSHOTS_PER_SCRIPT) {
            return {
              value: {
                ok: false,
                saved: false,
                blocked: true,
                code: 'SCREENSHOT_SCRIPT_QUOTA_EXCEEDED',
                reason: `At most ${MAX_SAVED_SCREENSHOTS_PER_SCRIPT} saved screenshots are allowed per browser call.`,
                url: currentUrl,
              },
              url: currentUrl,
            };
          }
          if (this.savedScreenshotsInRun >= MAX_SAVED_SCREENSHOTS_PER_RUN) {
            return {
              value: {
                ok: false,
                saved: false,
                blocked: true,
                code: 'SCREENSHOT_RUN_QUOTA_EXCEEDED',
                reason: `At most ${MAX_SAVED_SCREENSHOTS_PER_RUN} saved screenshots are allowed per browser run.`,
                url: currentUrl,
              },
              url: currentUrl,
            };
          }

          const urlCheck = checkSensitiveScreenshotUrl(rawUrl);
          if (!urlCheck.allowed) {
            return {
              value: {
                ok: false,
                saved: false,
                blocked: true,
                code: urlCheck.code,
                reason: urlCheck.reason,
                url: currentUrl,
              },
              url: currentUrl,
            };
          }

          const domCheck = await inspectSensitiveDomForScreenshot(this.activePage);
          if (!domCheck.allowed) {
            return {
              value: {
                ok: false,
                saved: false,
                blocked: true,
                code: domCheck.code,
                reason: domCheck.reason,
                url: currentUrl,
              },
              url: currentUrl,
            };
          }

          const captureTimeoutMs = Math.min(timeoutMs, DEFAULT_SAVED_SCREENSHOT_TIMEOUT_MS);
          const { buffer, fullPageApplied } = await withTemporaryScreenshotRedactionMask(
            this.activePage,
            () => captureBoundedJpegScreenshot(this.activePage, {
              quality,
              fullPage,
              timeoutMs: captureTimeoutMs,
            }),
          );

          // Post-capture TOCTOU verification: if the page navigated or entered ProtectedState
          // while the screenshot was being captured, discard the buffer and fail closed.
          const postUrl = this.safePageUrl();
          if (this.getProtectedState().isActive(postUrl)) {
            return {
              value: {
                ok: false,
                saved: false,
                blocked: true,
                code: 'PROTECTED_STATE_ACTIVE',
                reason: 'Blocked saving screenshot because the page entered Protected State during capture.',
                url: redactBrowserUrl(postUrl),
              },
              url: redactBrowserUrl(postUrl),
            };
          }
          const postUrlCheck = checkSensitiveScreenshotUrl(postUrl);
          if (!postUrlCheck.allowed) {
            return {
              value: {
                ok: false,
                saved: false,
                blocked: true,
                code: postUrlCheck.code,
                reason: postUrlCheck.reason,
                url: redactBrowserUrl(postUrl),
              },
              url: redactBrowserUrl(postUrl),
            };
          }
          if (postUrl !== rawUrl) {
            const postDomCheck = await inspectSensitiveDomForScreenshot(this.activePage);
            if (!postDomCheck.allowed) {
              return {
                value: {
                  ok: false,
                  saved: false,
                  blocked: true,
                  code: postDomCheck.code,
                  reason: postDomCheck.reason,
                  url: redactBrowserUrl(postUrl),
                },
                url: redactBrowserUrl(postUrl),
              };
            }
          }

          const finalCurrentUrl = redactBrowserUrl(postUrl);
          const rawTitle = await this.safePageTitle();
          const label = sanitizeScreenshotLabel(args.label, this.getProtectedState(), postUrl, rawTitle);
          const savedScreenshot = await persistSavedBrowserScreenshot({
            buffer,
            label,
            rawUrl: postUrl,
            title: rawTitle || undefined,
            fullPage: fullPageApplied,
            conversationId: this.options.taskKey,
          });
          this.savedScreenshotsInScript += 1;
          this.savedScreenshotsInRun += 1;
          this.recordSuccess('observe', 'read', finalCurrentUrl, rawTitle || undefined);

          return {
            value: {
              ok: true,
              saved: true,
              uri: savedScreenshot.uri,
              id: savedScreenshot.id,
              label: savedScreenshot.label,
              bytes: savedScreenshot.size,
              url: finalCurrentUrl,
              fullPage: fullPageApplied,
            },
            url: finalCurrentUrl,
            image: { data: buffer.toString('base64'), mimeType: 'image/jpeg' },
            savedScreenshot,
          };
        }

        let buf: Buffer;
        if (args.som === true) {
          const obs = await observePage(this.activePage, {
            epoch: this.secureForms.nextObservationEpoch(this.activePage),
            maxNodes: this.options.config.observation?.maxNodes ?? 180,
            includeOffscreen: fullPage,
            maxSummaryChars: this.maxSnapshotChars(),
          });
          this.lastObservedElements = obs.elements;
          buf = await captureSomScreenshot(this.activePage, obs.elements, { quality, fullPage, timeout: timeoutMs });
        } else {
          buf = await this.activePage.screenshot({ type: 'jpeg', quality, fullPage, timeout: timeoutMs });
        }
        const b64 = buf.toString('base64');
        this.recordSuccess('observe', 'read', currentUrl);
        return {
          value: { ok: true, bytes: buf.byteLength, url: currentUrl, ...(args.som === true ? { som: true, marks: this.lastObservedElements.length } : {}) },
          url: currentUrl,
          image: { data: b64, mimeType: 'image/jpeg' },
        };
      }

      case 'page.evaluate': {
        this.assertWritable('page.evaluate');
        this.getProtectedState().assertCommandAllowed('page.evaluate', this.safePageUrl());
        const expression = String(args.expression ?? '');
        const isFunction = Boolean(args.isFunction);
        const evalArg = args.arg;
        // Evaluate via Playwright's string-expression path (CDP Runtime.evaluate) instead of
        // page-world `new Function(...)` so strict CSP (`script-src` without `unsafe-eval`) works.
        const scriptToEval = isFunction
          ? `((__fn, __arg) => (typeof __fn === 'function' ? __fn(__arg) : __fn))((${expression}\n), ${serializeEvalArg(evalArg)})`
          : expression;
        const wrappedEval = wrapEvaluateWithWriteGuard(scriptToEval, {
          paymentPattern: PAYMENT_TEXT_RE,
          consequentialPattern: CONSEQUENTIAL_TEXT_RE,
          blockConsequential: this.options.config.security.consequentialActions !== 'allow',
          isExpression: isFunction,
        });
        const wrappedResult = await this.activePage.evaluate(wrappedEval) as Record<string, unknown> | undefined;
        if (wrappedResult && typeof wrappedResult === 'object' && EVAL_WRITE_GUARD_VIOLATION_KEY in wrappedResult) {
          const violation = wrappedResult[EVAL_WRITE_GUARD_VIOLATION_KEY] as EvaluateWriteGuardViolation;
          if (violation.kind === 'payment') {
            const reason = `Payment or purchase confirmation ("${violation.label}") requires manual user action.`;
            this.triggerFatalInterrupt(new GuardedBrowserInterrupt('POLICY_REQUIRES_USER', reason, {
              category: 'payment',
              reason,
              url: redactBrowserUrl(this.safePageUrl()),
              title: await this.safePageTitle(),
            }));
            throw this.pendingInterrupt!;
          }
          const reason = `Programmatic form submission or consequential click ("${violation.label}") inside page.evaluate() is blocked by the write guard. Use Playwright locators or page.ref() so security and approval policies can be enforced.`;
          this.triggerFatalInterrupt(new GuardedBrowserInterrupt('WRITE_GUARD_BLOCKED', reason));
          throw this.pendingInterrupt!;
        }
        const result = wrappedResult && typeof wrappedResult === 'object' && EVAL_WRITE_GUARD_OK_KEY in wrappedResult
          ? wrappedResult.value
          : wrappedResult;
        this.secureForms.markScriptExecuted(this.activePage);
        await this.verifyPostActionUrl();
        const sanitized = redactEvalResult(result);
        const json = JSON.stringify(sanitized);
        if (json && json.length > MAX_EVAL_RESULT_CHARS) {
          return this.ok(json.slice(0, MAX_EVAL_RESULT_CHARS) + '… [truncated]');
        }
        return this.ok(sanitized);
      }

      case 'page.reportStatus': {
        if (this.getProtectedState().isActive(this.safePageUrl())) {
          return this.ok({ emitted: false, reason: 'protected_state' });
        }
        if (this.statusEmitCount >= STATUS_REPORT_MAX_EMITS_PER_SCRIPT) {
          return this.ok({ emitted: false, reason: 'limit_reached' });
        }
        const now = Date.now();
        if (this.lastStatusEmitAtMs > 0 && now - this.lastStatusEmitAtMs < STATUS_REPORT_MIN_INTERVAL_MS) {
          return this.ok({ emitted: false, reason: 'throttled' });
        }
        const sanitized = sanitizeBrowserStatusText(args.text);
        if (!sanitized) {
          return this.ok({ emitted: false, reason: 'rejected' });
        }
        this.statusEmitCount += 1;
        this.lastStatusEmitAtMs = now;
        this.options.liveHandle.emitOverlay({ phase: 'acting', label: sanitized, targetRect: null });
        this.currentOnStatus?.(sanitized);
        return this.ok({ emitted: true, text: sanitized });
      }

      case 'page.networkLog': {
        const urlIncludes = typeof args.urlIncludes === 'string' ? args.urlIncludes : undefined;
        const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(100, args.limit)) : 30;
        const includeBody = args.includeBody !== false;
        const filtered = urlIncludes
          ? this.networkLog.filter((item) => item.url.includes(urlIncludes))
          : this.networkLog;
        const sliced = filtered.slice(-limit);
        if (includeBody && !this.getProtectedState().isActive(this.safePageUrl())) {
          await Promise.all(sliced.map(async (item) => {
            if (item.bodyHydrated || !item.rawResponse) return;
            const res = item.rawResponse;
            const rawCt = item.rawContentType ?? item.contentType ?? '';
            item.rawResponse = undefined;
            item.rawContentType = undefined;
            item.bodyHydrated = true;
            this.bufferedResponseRefs = Math.max(0, this.bufferedResponseRefs - 1);
            try {
              const body = await res.text();
              if (body && body.length <= MAX_NETWORK_BODY_BYTES && !this.getProtectedState().isActive(this.safePageUrl())) {
                item.bodyPreview = redactSensitiveNetworkPayload(body, rawCt);
              }
            } catch {
              // Ignore unreadable or already-evicted response bodies.
            }
          }));
        }
        const out: GuardedNetworkEntry[] = sliced.map((item) => ({
          url: item.url,
          method: item.method,
          ...(item.status !== undefined ? { status: item.status } : {}),
          resourceType: item.resourceType,
          ...(item.contentType ? { contentType: item.contentType } : {}),
          ...(includeBody && item.bodyPreview !== undefined ? { bodyPreview: item.bodyPreview } : {}),
          ...(item.failed !== undefined ? { failed: item.failed } : {}),
          timestamp: item.timestamp,
        }));
        return this.ok(out);
      }

      case 'mouse.click': {
        this.assertWritable('mouse.click');
        const x = Number(args.x);
        const y = Number(args.y);
        await this.guardCoordinateClick(x, y);
        this.emitOverlayPoint(x, y, 'Click', true);
        await this.activePage.mouse.click(x, y, {
          button: args.button as 'left' | 'right' | 'middle' | undefined,
          clickCount: typeof args.clickCount === 'number' ? args.clickCount : 1,
        });
        await this.verifyPostActionUrl();
        return this.ok(true);
      }

      case 'mouse.move':
        this.assertWritable('mouse.move');
        this.emitOverlayPoint(Number(args.x), Number(args.y), 'Move', false);
        await this.activePage.mouse.move(Number(args.x), Number(args.y));
        return this.ok(true);

      case 'mouse.wheel':
        this.assertWritable('mouse.wheel');
        await this.activePage.mouse.wheel(Number(args.deltaX ?? 0), Number(args.deltaY ?? 0));
        return this.ok(true);

      case 'mouse.down':
        this.assertWritable('mouse.down');
        await this.activePage.mouse.down({ button: args.button as 'left' | 'right' | 'middle' | undefined });
        return this.ok(true);

      case 'mouse.up':
        this.assertWritable('mouse.up');
        await this.activePage.mouse.up({ button: args.button as 'left' | 'right' | 'middle' | undefined });
        return this.ok(true);

      case 'keyboard.press':
        this.assertWritable('keyboard.press');
        await this.activePage.keyboard.press(String(args.key ?? ''));
        await this.verifyPostActionUrl();
        return this.ok(true);

      case 'keyboard.type':
        this.assertWritable('keyboard.type');
        await this.activePage.keyboard.type(String(args.text ?? ''));
        return this.ok(true);

      case 'tabs.list': {
        const tabs = await Promise.all(
          this.getTabsSummary().map(async (tab) => {
            const p = this.pages.get(tab.id);
            return { ...tab, title: p ? await this.safePageTitle(p) : '' };
          }),
        );
        return this.ok(tabs);
      }

      case 'tabs.create': {
        const tabId = await this.createNewTab(typeof args.url === 'string' ? args.url : undefined);
        return this.ok({ id: tabId, url: redactBrowserUrl(this.safePageUrl()) });
      }

      case 'tabs.switch': {
        const target = args.target;
        const tabId = typeof target === 'number'
          ? this.getTabsSummary()[target]?.id
          : String(target ?? '');
        if (!tabId) throw new Error('Invalid tab target.');
        await this.switchTabById(tabId);
        return this.ok({ id: tabId, url: redactBrowserUrl(this.safePageUrl()), title: await this.safePageTitle() });
      }

      case 'tabs.close': {
        const target = args.target;
        const tabId = target === undefined
          ? this.getActiveTabId()
          : typeof target === 'number'
            ? this.getTabsSummary()[target]?.id
            : String(target);
        if (tabId) await this.closeTabById(tabId);
        return this.ok({ closed: tabId ?? null, activeTabId: this.getActiveTabId() ?? null });
      }

      case 'session.close': {
        this.requestedClose = true;
        return this.ok({ closed: true });
      }

      case 'vault.list': {
        const url = this.safePageUrl();
        if (!this.options.vault) return this.ok([]);
        const entries = this.options.vault.matchOrigin(url).map((entry) => ({
          id: entry.id,
          label: entry.label,
          username: entry.usernameHint,
          policy: entry.policy,
          hasTotp: entry.hasTotp,
          sensitiveOrigin: entry.sensitiveOrigin,
        }));
        return this.ok(entries);
      }

      case 'vault.fill':
        return this.handleVaultFill(String(args.credentialId ?? ''), Boolean(args.submit), false);

      case 'vault.fillTotp':
        return this.handleVaultFill(String(args.credentialId ?? ''), Boolean(args.submit), true);

      case 'user.takeover': {
        const category = (args.category as BrowserAssistanceCategory | undefined) ?? 'other';
        const reason = String(args.reason ?? 'User action is required in the browser.');
        const formHints = (category === 'login' || category === 'mfa')
          ? await this.probeLoginFormHints()
          : undefined;
        const takeover: BrowserTakeoverRequest = {
          category,
          reason,
          url: redactBrowserUrl(this.safePageUrl()),
          title: await this.safePageTitle(),
          ...(formHints ? { formHints } : {}),
        };
        this.options.hostFacts?.recordTakeover(this.options.taskKey, {
          browserSessionId: this.options.sessionId,
          reason,
          url: takeover.url,
        });
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt('TAKEOVER_REQUIRED', reason, takeover));
        throw this.pendingInterrupt!;
      }

      case 'user.confirm': {
        const summary = String(args.summary ?? 'Confirm browser action');
        const detail = typeof args.detail === 'string' ? args.detail : '';
        if (!this.options.requestApproval) {
          return this.ok({ approved: false, reason: 'No interactive approval channel is available.' });
        }
        const decision = this.normalizeApprovalOutcome(await this.options.requestApproval({
          operation: 'Submit form',
          destination: redactBrowserUrl(this.safePageUrl()),
          fingerprint: hashFingerprint(`confirm:${summary}:${detail}:${this.safePageUrl()}`),
          summary: detail ? `${summary} (${detail})` : summary,
        }));
        if (decision === 'waiting') {
          this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
            'APPROVAL_WAITING',
            `Waiting for user approval: ${summary}`,
          ));
          throw this.pendingInterrupt!;
        }
        return this.ok({ approved: decision === 'approved' });
      }

      case 'playbooks.list': {
        if (!this.options.playbooks) return this.ok([]);
        const requested = typeof args.origin === 'string' && args.origin.trim() ? args.origin.trim() : undefined;
        const targetOrigin = requested === '*' ? undefined : (requested ?? safeOrigin(this.safePageUrl()));
        if (!targetOrigin && requested !== '*') return this.ok([]);
        try {
          const items = this.options.playbooks.list(targetOrigin).map(toPlaybookSummary);
          return this.ok(items);
        } catch {
          return this.ok([]);
        }
      }

      case 'playbooks.get': {
        if (!this.options.playbooks) return this.ok(null);
        const id = String(args.id ?? '').trim();
        if (!id) throw new Error('playbooks.get requires a playbook id.');
        const found = this.options.playbooks.get(id);
        return this.ok(found ?? null);
      }

      case 'playbooks.save': {
        this.assertWritable('playbooks.save');
        if (!this.options.playbooks) {
          throw new Error('Site playbooks are not enabled in this session.');
        }
        const rawOrigin = typeof args.origin === 'string' && args.origin.trim()
          ? args.origin.trim()
          : safeOrigin(this.safePageUrl());
        if (!rawOrigin) {
          throw new Error('playbooks.save requires an active http(s) page or explicit origin.');
        }
        const saved = this.options.playbooks.save({
          ...(typeof args.id === 'string' && args.id.trim() ? { id: args.id } : {}),
          origin: rawOrigin,
          name: String(args.name ?? ''),
          description: typeof args.description === 'string' ? args.description : undefined,
          entryUrl: typeof args.entryUrl === 'string' ? args.entryUrl : this.safePageUrl(),
          hints: Array.isArray(args.hints) ? args.hints.map(String) : undefined,
          recipe: typeof args.recipe === 'string' ? args.recipe : undefined,
        });
        return this.ok(toPlaybookSummary(saved));
      }

      case 'playbooks.report': {
        if (!this.options.playbooks) return this.ok(null);
        const id = String(args.id ?? '').trim();
        if (!id) throw new Error('playbooks.report requires a playbook id.');
        const updated = this.options.playbooks.reportOutcome(id, {
          ok: Boolean(args.ok),
          drifted: Boolean(args.drifted),
          error: typeof args.error === 'string' ? args.error : undefined,
        });
        return this.ok(updated ? toPlaybookSummary(updated) : null);
      }

      case 'playbooks.delete': {
        this.assertWritable('playbooks.delete');
        if (!this.options.playbooks) return this.ok(false);
        const id = String(args.id ?? '').trim();
        if (!id) return this.ok(false);
        return this.ok(this.options.playbooks.delete(id));
      }

      default:
        if (op.startsWith('locator.')) {
          return this.handleLocatorRpc(op, req.chain ?? [], args, timeoutMs);
        }
        if (op.startsWith('ref.')) {
          return this.handleRefRpc(op, args, timeoutMs);
        }
        throw new Error(`Unsupported browser RPC operation: ${op}`);
    }
  }

  private shouldAutoCaptureSom(): boolean {
    const mode = this.options.config.observation?.nativeSom ?? 'auto';
    if (mode === 'never') return false;
    if (mode === 'always') return true;
    return Boolean(browserDelegateContext.getStore()?.supportsVision);
  }

  private async handleRefRpc(
    op: string,
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<BrowserRpcResponse> {
    const refId = String(args.ref ?? '').trim();
    if (!refId) throw new Error(`Ref operation "${op}" requires a ref ID (e.g. "e1").`);
    this.getProtectedState().assertCommandAllowed(op, this.safePageUrl(), [refId]);

    const el = await resolveElementRefHandle(this.activePage, refId);
    try {
      switch (op) {
        case 'ref.click':
        case 'ref.dblclick': {
          this.assertWritable(op);
          await this.guardElementHandleInteraction(el, op === 'ref.dblclick' ? 'Double click' : 'Click', true);
          if (op === 'ref.dblclick') {
            await el.dblclick({ timeout: timeoutMs, force: Boolean(args.force) });
          } else {
            await el.click({
              timeout: timeoutMs,
              button: args.button as 'left' | 'right' | 'middle' | undefined,
              force: Boolean(args.force),
            });
          }
          await this.verifyPostActionUrl();
          this.recordSuccess('click', 'draft', redactBrowserUrl(this.safePageUrl()));
          return this.ok(true);
        }

        case 'ref.hover':
          this.assertWritable(op);
          await this.emitOverlayForElementHandle(el, 'Hover', false);
          await el.hover({ timeout: timeoutMs });
          return this.ok(true);

        case 'ref.fill':
          this.assertWritable(op);
          await this.emitOverlayForElementHandle(el, 'Fill', false);
          await el.fill(String(args.value ?? ''), { timeout: timeoutMs });
          this.recordSuccess('fill', 'draft', redactBrowserUrl(this.safePageUrl()));
          return this.ok(true);

        case 'ref.press': {
          this.assertWritable(op);
          const key = String(args.key ?? '');
          if (key === 'Enter') {
            await this.guardElementHandleInteraction(el, 'Submit (Enter)', false);
          } else {
            await this.emitOverlayForElementHandle(el, `Press ${key}`, false);
          }
          await el.press(key, { timeout: timeoutMs });
          await this.verifyPostActionUrl();
          return this.ok(true);
        }

        case 'ref.selectOption':
          this.assertWritable(op);
          await this.emitOverlayForElementHandle(el, 'Select', false);
          return this.ok(await el.selectOption(args.values as string | string[], { timeout: timeoutMs }));

        case 'ref.check':
          this.assertWritable(op);
          await this.emitOverlayForElementHandle(el, 'Check', true);
          await el.check({ timeout: timeoutMs });
          return this.ok(true);

        case 'ref.uncheck':
          this.assertWritable(op);
          await this.emitOverlayForElementHandle(el, 'Uncheck', true);
          await el.uncheck({ timeout: timeoutMs });
          return this.ok(true);

        case 'ref.setInputFiles': {
          this.assertWritable(op);
          const rawFiles = Array.isArray(args.files) ? args.files.map(String) : [];
          const box = await el.boundingBox().catch(() => null);
          const stagedPaths = await this.guardUploadFiles(box, rawFiles);
          const isFileInput = await el.evaluate((node: unknown) => {
            const targetEl = node as { tagName?: string; type?: string };
            return (targetEl.tagName ?? '').toUpperCase() === 'INPUT' && (targetEl.type ?? '').toLowerCase() === 'file';
          }).catch(() => false);
          await this.uploadViaTarget(el, isFileInput, stagedPaths, timeoutMs);
          return this.ok({ uploaded: stagedPaths.length });
        }

        case 'ref.scrollIntoViewIfNeeded':
          await el.scrollIntoViewIfNeeded({ timeout: timeoutMs });
          return this.ok(true);

        case 'ref.innerText':
          return this.ok(truncateText(await el.innerText(), this.maxSnapshotChars()));

        case 'ref.textContent':
          return this.ok(truncateText((await el.textContent()) ?? '', this.maxSnapshotChars()));

        case 'ref.inputValue': {
          const isPassword = await el.evaluate((node: unknown) => {
            const input = node as { tagName?: string; type?: string } | null;
            return input?.tagName?.toUpperCase() === 'INPUT' && (input.type || '').toLowerCase() === 'password';
          }).catch(() => false);
          if (isPassword) return this.ok('[REDACTED]');
          return this.ok(await el.inputValue({ timeout: timeoutMs }));
        }

        case 'ref.isVisible':
          return this.ok(await el.isVisible());

        case 'ref.boundingBox':
          return this.ok(await el.boundingBox());

        default:
          throw new Error(`Unsupported ref operation: ${op}`);
      }
    } finally {
      await el.dispose().catch(() => {});
    }
  }

  private async handleLocatorRpc(
    op: string,
    chain: LocatorStep[],
    args: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<BrowserRpcResponse> {
    if (!chain.length) throw new Error(`Locator operation "${op}" requires a locator chain.`);
    const rawSelectors = chain
      .filter((step): step is Extract<LocatorStep, { kind: 'locator' | 'frameLocator' }> =>
        step.kind === 'locator' || step.kind === 'frameLocator')
      .map((step) => step.selector);
    this.getProtectedState().assertCommandAllowed(op, this.safePageUrl(), rawSelectors);
    const locator = this.resolveLocator(chain);

    switch (op) {
      case 'locator.click':
      case 'locator.dblclick': {
        this.assertWritable(op);
        await this.guardLocatorInteraction(locator, op === 'locator.dblclick' ? 'Double click' : 'Click', true, timeoutMs);
        if (op === 'locator.dblclick') {
          await locator.dblclick({ timeout: timeoutMs, force: Boolean(args.force) });
        } else {
          await locator.click({
            timeout: timeoutMs,
            button: args.button as 'left' | 'right' | 'middle' | undefined,
            force: Boolean(args.force),
          });
        }
        await this.verifyPostActionUrl();
        this.recordSuccess('click', 'draft', redactBrowserUrl(this.safePageUrl()));
        return this.ok(true);
      }

      case 'locator.hover':
        this.assertWritable(op);
        await this.emitOverlayForLocator(locator, 'Hover', false, timeoutMs);
        await locator.hover({ timeout: timeoutMs });
        return this.ok(true);

      case 'locator.fill': {
        this.assertWritable(op);
        await this.emitOverlayForLocator(locator, 'Fill', false, timeoutMs);
        await locator.fill(String(args.value ?? ''), { timeout: timeoutMs });
        this.recordSuccess('fill', 'draft', redactBrowserUrl(this.safePageUrl()));
        return this.ok(true);
      }

      case 'locator.pressSequentially': {
        this.assertWritable(op);
        await this.emitOverlayForLocator(locator, 'Type', false, timeoutMs);
        await locator.pressSequentially(String(args.text ?? ''), {
          timeout: timeoutMs,
          delay: typeof args.delay === 'number' ? args.delay : undefined,
        });
        return this.ok(true);
      }

      case 'locator.press': {
        this.assertWritable(op);
        const key = String(args.key ?? '');
        if (key === 'Enter') {
          await this.guardLocatorInteraction(locator, 'Submit (Enter)', false, timeoutMs);
        } else {
          await this.emitOverlayForLocator(locator, `Press ${key}`, false, timeoutMs);
        }
        await locator.press(key, { timeout: timeoutMs });
        await this.verifyPostActionUrl();
        return this.ok(true);
      }

      case 'locator.selectOption':
        this.assertWritable(op);
        await this.emitOverlayForLocator(locator, 'Select', false, timeoutMs);
        return this.ok(await locator.selectOption(args.values as string | string[], { timeout: timeoutMs }));

      case 'locator.check':
        this.assertWritable(op);
        await this.emitOverlayForLocator(locator, 'Check', true, timeoutMs);
        await locator.check({ timeout: timeoutMs });
        return this.ok(true);

      case 'locator.uncheck':
        this.assertWritable(op);
        await this.emitOverlayForLocator(locator, 'Uncheck', true, timeoutMs);
        await locator.uncheck({ timeout: timeoutMs });
        return this.ok(true);

      case 'locator.scrollIntoViewIfNeeded':
        await locator.scrollIntoViewIfNeeded({ timeout: timeoutMs });
        return this.ok(true);

      case 'locator.setInputFiles': {
        this.assertWritable(op);
        const rawFiles = Array.isArray(args.files) ? args.files.map(String) : [];
        const box = await locator.boundingBox({ timeout: Math.min(timeoutMs, 3_000) }).catch(() => null);
        const stagedPaths = await this.guardUploadFiles(box, rawFiles);
        const isFileInput = await locator.evaluate((node: unknown) => {
          const targetEl = node as { tagName?: string; type?: string };
          return (targetEl.tagName ?? '').toUpperCase() === 'INPUT' && (targetEl.type ?? '').toLowerCase() === 'file';
        }, undefined, { timeout: Math.min(timeoutMs, 3_000) }).catch(() => false);
        await this.uploadViaTarget(locator, isFileInput, stagedPaths, timeoutMs);
        return this.ok({ uploaded: stagedPaths.length });
      }

      case 'locator.waitFor':
        await locator.waitFor({
          state: args.state as 'attached' | 'detached' | 'visible' | 'hidden' | undefined,
          timeout: timeoutMs,
        });
        return this.ok(true);

      case 'locator.innerText':
        return this.ok(await locator.innerText({ timeout: timeoutMs }));

      case 'locator.textContent':
        return this.ok(await locator.textContent({ timeout: timeoutMs }));

      case 'locator.getAttribute':
        return this.ok(await locator.getAttribute(String(args.name ?? ''), { timeout: timeoutMs }));

      case 'locator.inputValue': {
        const isPassword = await locator.evaluate((el: unknown) => {
          const input = el as { tagName?: string; type?: string } | null;
          return input?.tagName?.toUpperCase() === 'INPUT' && (input.type || '').toLowerCase() === 'password';
        }, undefined, { timeout: timeoutMs });
        if (isPassword) return this.ok('[REDACTED]');
        return this.ok(await locator.inputValue({ timeout: timeoutMs }));
      }

      case 'locator.isVisible':
        return this.ok(await locator.isVisible());

      case 'locator.isEnabled':
        return this.ok(await locator.isEnabled({ timeout: timeoutMs }));

      case 'locator.isChecked':
        return this.ok(await locator.isChecked({ timeout: timeoutMs }));

      case 'locator.count':
        return this.ok(await locator.count());

      case 'locator.allInnerTexts':
        return this.ok(await locator.allInnerTexts());

      case 'locator.allTextContents':
        return this.ok(await locator.allTextContents());

      case 'locator.boundingBox':
        return this.ok(await locator.boundingBox({ timeout: timeoutMs }));

      case 'locator.ariaSnapshot':
        return this.ok(truncateText(maskPasswordBulletsInAriaSnapshot(await locator.ariaSnapshot({ timeout: timeoutMs })), this.maxSnapshotChars()));

      default:
        throw new Error(`Unsupported locator operation: ${op}`);
    }
  }

  private resolveLocator(chain: LocatorStep[]): Locator {
    let current: Page | FrameLocator | Locator = this.activePage;
    for (const step of chain) {
      const opts = 'options' in step && step.options ? deserializeArgs(step.options) as Record<string, unknown> : undefined;
      switch (step.kind) {
        case 'locator':
          current = current.locator(step.selector);
          break;
        case 'frameLocator':
          current = current.frameLocator(step.selector);
          break;
        case 'getByRole':
          current = current.getByRole(step.role as never, opts as never);
          break;
        case 'getByText':
          current = current.getByText(deserializeArgs(step.text) as string | RegExp, opts as never);
          break;
        case 'getByLabel':
          current = current.getByLabel(deserializeArgs(step.text) as string | RegExp, opts as never);
          break;
        case 'getByPlaceholder':
          current = current.getByPlaceholder(deserializeArgs(step.text) as string | RegExp, opts as never);
          break;
        case 'getByTestId':
          current = current.getByTestId(deserializeArgs(step.testId) as string | RegExp);
          break;
        case 'filter':
          if (!('filter' in current)) throw new Error('.filter() can only be called on a Locator.');
          current = (current as Locator).filter(opts as never);
          break;
        case 'first':
          if (!('first' in current)) throw new Error('.first() can only be called on a Locator.');
          current = (current as Locator).first();
          break;
        case 'last':
          if (!('last' in current)) throw new Error('.last() can only be called on a Locator.');
          current = (current as Locator).last();
          break;
        case 'nth':
          if (!('nth' in current)) throw new Error('.nth() can only be called on a Locator.');
          current = (current as Locator).nth(step.index);
          break;
      }
    }
    if (!('click' in current)) {
      throw new Error('Locator chain ended on a FrameLocator; chain a locator method before invoking an action.');
    }
    return current as Locator;
  }

  private async guardedGoto(
    rawUrl: string,
    navOptions?: { waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit'; timeout?: number },
  ): Promise<void> {
    if (this.options.attachedTabConstraint?.allowedOrigin) {
      const targetOrigin = safeOrigin(rawUrl);
      if (targetOrigin !== this.options.attachedTabConstraint.allowedOrigin) {
        throw new Error(`Navigation outside attached tab origin (${this.options.attachedTabConstraint.allowedOrigin}) is blocked.`);
      }
    }

    const privateHostAllowed = isHostPrivateAllowed(rawUrl, this.options.config.security.allowedPrivateHosts);
    try {
      assertBrowserUrlAllowed(rawUrl, { privateHostAllowed });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Blocked URL';
      this.recordBlocked('goto', 'BLOCKED_URL', message, rawUrl);
      throw new GuardedBrowserInterrupt('BLOCKED_URL', message);
    }

    const domainDecision = evaluateDomainPolicy(rawUrl, this.options.config.security.domainPolicy);
    if (domainDecision.decision === 'deny') {
      this.recordBlocked('goto', domainDecision.code, domainDecision.reason, rawUrl);
      if (domainDecision.code === 'POLICY_REQUIRES_USER') {
        const takeover: BrowserTakeoverRequest = {
          category: isProtectedPaymentUrl(rawUrl) ? 'payment' : 'other',
          reason: domainDecision.reason,
          url: redactBrowserUrl(rawUrl),
          title: await this.safePageTitle(),
        };
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt('POLICY_REQUIRES_USER', domainDecision.reason, takeover));
        throw this.pendingInterrupt!;
      }
      throw new GuardedBrowserInterrupt('BLOCKED_URL', domainDecision.reason);
    }

    const nextOrigin = safeOrigin(rawUrl);
    if (this.activeOrigin && nextOrigin && nextOrigin !== this.activeOrigin) {
      const policy = this.options.config.security.crossDomainNavigation;
      if (policy === 'deny') {
        const msg = `Cross-domain navigation from ${this.activeOrigin} to ${nextOrigin} is denied by browser security policy.`;
        this.recordBlocked('goto', 'BLOCKED_URL', msg, rawUrl);
        throw new GuardedBrowserInterrupt('BLOCKED_URL', msg);
      }
      if (policy === 'ask' && this.options.requestCrossDomainApproval) {
        const decision = this.normalizeApprovalOutcome(
          await this.options.requestCrossDomainApproval(this.activeOrigin, redactBrowserUrl(rawUrl)),
        );
        if (decision === 'waiting') {
          this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
            'APPROVAL_WAITING',
            `Waiting for user approval to open ${nextOrigin}.`,
          ));
          throw this.pendingInterrupt!;
        }
        if (decision !== 'approved') {
          throw new Error(`Cross-domain navigation to ${nextOrigin} was denied by the user.`);
        }
        this.approvedNavigationOrigins.add(nextOrigin);
      }
      this.options.uploadStaging?.clearTaskUploads(this.options.taskKey);
    }

    try {
      await this.activePage.goto(rawUrl, navOptions);
      await this.verifyPostActionUrl();
    } finally {
      if (nextOrigin) this.approvedNavigationOrigins.delete(nextOrigin);
    }
  }

  private async verifyPostActionUrl(): Promise<void> {
    const finalUrl = this.safePageUrl();
    const privateHostAllowed = isHostPrivateAllowed(finalUrl, this.options.config.security.allowedPrivateHosts);
    const redirectErr = checkPostRedirectUrl(finalUrl, { privateHostAllowed });
    if (redirectErr) {
      this.recordBlocked('navigate', 'BLOCKED_URL', redirectErr, finalUrl);
      await this.activePage.goto('about:blank').catch(() => {});
      throw new GuardedBrowserInterrupt('BLOCKED_URL', redirectErr);
    }

    const nextOrigin = safeOrigin(finalUrl);
    if (nextOrigin && this.activeOrigin && nextOrigin !== this.activeOrigin) {
      this.options.uploadStaging?.clearTaskUploads(this.options.taskKey);
    }
    if (nextOrigin) {
      this.activeOrigin = nextOrigin;
    }
    this.writeGuard.onNavigate(finalUrl);
    // Re-evaluate Protected State; automatically releases if document URL/path changed.
    this.getProtectedState().isActive(finalUrl);

    if (this.options.config.security.domainPolicy.protectedPaymentPatterns !== false && isProtectedPaymentUrl(finalUrl)) {
      const reason = `Payment or checkout page (${new URL(finalUrl).hostname}) requires manual user completion.`;
      const takeover: BrowserTakeoverRequest = {
        category: 'payment',
        reason,
        url: redactBrowserUrl(finalUrl),
        title: await this.safePageTitle(),
      };
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt('POLICY_REQUIRES_USER', reason, takeover));
      throw this.pendingInterrupt!;
    }
  }

  private async guardLocatorInteraction(
    locator: Locator,
    label: string,
    ripple: boolean,
    timeoutMs?: number,
  ): Promise<void> {
    const evalTimeout = timeoutMs ? Math.min(timeoutMs, 5_000) : 5_000;
    // Combine element metadata + viewport bounding box into a single browser evaluation
    // instead of sequential `boundingBox()` + `evaluate()` CDP roundtrips.
    const meta = await locator.evaluate((el: unknown) => {
      const htmlEl = el as {
        innerText?: string;
        tagName?: string;
        getAttribute?: (name: string) => string | null;
        getBoundingClientRect?: () => { x: number; y: number; width: number; height: number };
      };
      const text = (htmlEl.innerText || htmlEl.getAttribute?.('aria-label') || htmlEl.getAttribute?.('value') || '').trim().slice(0, 120);
      const tag = (htmlEl.tagName || '').toLowerCase();
      const type = (htmlEl.getAttribute?.('type') || '').toLowerCase();
      const role = (htmlEl.getAttribute?.('role') || '').toLowerCase();
      const rect = htmlEl.getBoundingClientRect?.();
      const box = rect && rect.width > 0 && rect.height > 0
        ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        : null;
      return { text, tag, type, role, box };
    }, undefined, { timeout: evalTimeout }).catch(() => ({ text: '', tag: '', type: '', role: '', box: null as { x: number; y: number; width: number; height: number } | null }));

    await this.evaluateInteractionPolicy(meta, label, ripple);
  }

  private async guardElementHandleInteraction(el: ElementHandle, label: string, ripple: boolean): Promise<void> {
    const meta = await el.evaluate((node: unknown) => {
      const htmlEl = node as {
        innerText?: string;
        tagName?: string;
        getAttribute?: (name: string) => string | null;
        getBoundingClientRect?: () => { x: number; y: number; width: number; height: number };
      };
      const text = (htmlEl.innerText || htmlEl.getAttribute?.('aria-label') || htmlEl.getAttribute?.('value') || '').trim().slice(0, 120);
      const tag = (htmlEl.tagName || '').toLowerCase();
      const type = (htmlEl.getAttribute?.('type') || '').toLowerCase();
      const role = (htmlEl.getAttribute?.('role') || '').toLowerCase();
      const rect = htmlEl.getBoundingClientRect?.();
      const box = rect && rect.width > 0 && rect.height > 0
        ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
        : null;
      return { text, tag, type, role, box };
    }).catch(() => ({ text: '', tag: '', type: '', role: '', box: null as { x: number; y: number; width: number; height: number } | null }));

    await this.evaluateInteractionPolicy(meta, label, ripple);
  }

  private async emitOverlayForElementHandle(el: ElementHandle, label: string, ripple: boolean): Promise<void> {
    if (!this.options.liveHandle.hasActiveOverlayConsumer()) {
      this.options.liveHandle.emitOverlay({ phase: 'acting', label, targetRect: null, ripple });
      return;
    }
    const box = await el.boundingBox().catch(() => null);
    if (!box) return;
    this.options.liveHandle.emitOverlay({
      phase: 'acting',
      label,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      targetRect: box,
      ripple,
    });
  }

  private async evaluateInteractionPolicy(
    meta: { text: string; tag: string; type: string; role: string; box: { x: number; y: number; width: number; height: number } | null },
    label: string,
    ripple: boolean,
  ): Promise<void> {
    const box = meta.box;
    const vp = this.options.liveHandle.getViewport();
    if (box) {
      this.options.liveHandle.emitOverlay({
        phase: 'acting',
        label,
        x: box.x + box.width / 2,
        y: box.y + box.height / 2,
        targetRect: box,
        ripple,
      });
    }

    if (PAYMENT_TEXT_RE.test(meta.text)) {
      const reason = `Payment or purchase confirmation ("${meta.text}") requires manual user action.`;
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt('POLICY_REQUIRES_USER', reason, {
        category: 'payment',
        reason,
        url: redactBrowserUrl(this.safePageUrl()),
        title: await this.safePageTitle(),
      }));
      throw this.pendingInterrupt!;
    }

    const isConsequential = meta.type === 'submit'
      || CONSEQUENTIAL_TEXT_RE.test(meta.text);

    if (!isConsequential) return;
    const currentUrl = this.safePageUrl();
    const dupCheck = this.writeGuard.isDuplicateSubmit(currentUrl, meta.tag, meta.text || label);
    if (dupCheck.duplicate) {
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
        'WRITE_GUARD_BLOCKED',
        dupCheck.reason ?? `Duplicate consequential submit ("${meta.text || label}") blocked by write guard.`,
      ));
      throw this.pendingInterrupt!;
    }
    const policy = this.options.config.security.consequentialActions;
    if (policy === 'deny') {
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
        'WRITE_GUARD_BLOCKED',
        `Consequential browser action ("${meta.text || label}") is denied by security policy.`,
      ));
      throw this.pendingInterrupt!;
    }
    if (policy === 'ask' && this.options.requestApproval) {
      const decision = this.normalizeApprovalOutcome(await this.options.requestApproval({
        operation: 'Submit form',
        destination: redactBrowserUrl(currentUrl),
        fingerprint: hashFingerprint(`click:${meta.tag}:${meta.text}:${currentUrl}`),
        summary: meta.text ? `${label}: "${meta.text}"` : label,
        targetRect: normalizeRect(box, vp),
      }));
      if (decision === 'waiting') {
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
          'APPROVAL_WAITING',
          `Waiting for user approval for "${meta.text || label}".`,
        ));
        throw this.pendingInterrupt!;
      }
      if (decision !== 'approved') {
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
          'WRITE_GUARD_BLOCKED',
          `User declined browser action: "${meta.text || label}".`,
        ));
        throw this.pendingInterrupt!;
      }
    }
    this.writeGuard.recordSubmit(currentUrl, meta.tag, meta.text || label);
  }

  private async guardCoordinateClick(x: number, y: number): Promise<void> {
    const info = await this.activePage.evaluate(({ px, py }) => {
      type PointEl = {
        innerText?: string;
        tagName?: string;
        type?: string;
        getAttribute?: (name: string) => string | null;
        getBoundingClientRect?: () => { left: number; top: number };
        closest?: (selector: string) => PointEl | null;
        shadowRoot?: { elementFromPoint?: (a: number, b: number) => PointEl | null } | null;
        contentDocument?: { elementFromPoint?: (a: number, b: number) => PointEl | null } | null;
      };
      const doc = (globalThis as { document?: { elementFromPoint?: (a: number, b: number) => PointEl | null } }).document;
      let curX = px;
      let curY = py;
      let el = doc?.elementFromPoint?.(curX, curY) ?? null;
      let depth = 0;
      while (el && depth < 6) {
        if (el.shadowRoot?.elementFromPoint) {
          const inner = el.shadowRoot.elementFromPoint(curX, curY);
          if (!inner || inner === el) break;
          el = inner;
          depth += 1;
          continue;
        }
        if ((el.tagName || '').toLowerCase() === 'iframe') {
          try {
            const frameDoc = el.contentDocument;
            const rect = el.getBoundingClientRect?.();
            if (frameDoc?.elementFromPoint && rect) {
              curX -= rect.left;
              curY -= rect.top;
              const inner = frameDoc.elementFromPoint(curX, curY);
              if (inner) {
                el = inner;
                depth += 1;
                continue;
              }
            }
          } catch {
            // Cross-origin iframe; cannot inspect inside.
          }
        }
        break;
      }
      if (!el) return { label: '', tag: '', type: '' };
      const target = el.closest?.('button, a, [role="button"], input[type="submit"], input[type="button"]') ?? el;
      const label = (target.innerText || target.getAttribute?.('aria-label') || target.getAttribute?.('value') || '').trim().slice(0, 120);
      const tag = (target.tagName || '').toLowerCase();
      const type = (target.type || target.getAttribute?.('type') || '').toLowerCase();
      return { label, tag, type };
    }, { px: x, py: y }).catch(() => ({ label: '', tag: '', type: '' }));

    const label = info.label;
    if (PAYMENT_TEXT_RE.test(label)) {
      const reason = `Payment button ("${label}") requires manual user action.`;
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt('POLICY_REQUIRES_USER', reason, {
        category: 'payment',
        reason,
        url: redactBrowserUrl(this.safePageUrl()),
        title: await this.safePageTitle(),
      }));
      throw this.pendingInterrupt!;
    }
    if (info.type !== 'submit' && !CONSEQUENTIAL_TEXT_RE.test(label)) return;
    const currentUrl = this.safePageUrl();
    const dupCheck = this.writeGuard.isDuplicateSubmit(currentUrl, info.tag || 'button', label || 'submit');
    if (dupCheck.duplicate) {
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
        'WRITE_GUARD_BLOCKED',
        dupCheck.reason ?? `Duplicate consequential click ("${label || 'submit'}") blocked by write guard.`,
      ));
      throw this.pendingInterrupt!;
    }
    const policy = this.options.config.security.consequentialActions;
    if (policy === 'deny') {
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
        'WRITE_GUARD_BLOCKED',
        `Consequential click ("${label || 'submit'}") is denied by policy.`,
      ));
      throw this.pendingInterrupt!;
    }
    if (policy === 'ask' && this.options.requestApproval) {
      const vp = this.options.liveHandle.getViewport();
      const decision = this.normalizeApprovalOutcome(await this.options.requestApproval({
        operation: 'Submit form',
        destination: redactBrowserUrl(currentUrl),
        fingerprint: hashFingerprint(`point:${Math.round(x)},${Math.round(y)}:${label}:${currentUrl}`),
        summary: `Click "${label || 'submit'}"`,
        targetRect: normalizeRect({ x: Math.max(0, x - 24), y: Math.max(0, y - 16), width: 48, height: 32 }, vp),
      }));
      if (decision === 'waiting') {
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
          'APPROVAL_WAITING',
          `Waiting for user approval to click "${label || 'submit'}".`,
        ));
        throw this.pendingInterrupt!;
      }
      if (decision !== 'approved') {
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
          'WRITE_GUARD_BLOCKED',
          `User declined click on "${label || 'submit'}".`,
        ));
        throw this.pendingInterrupt!;
      }
    }
    this.writeGuard.recordSubmit(currentUrl, info.tag || 'button', label || 'submit');
  }

  private async uploadViaTarget(
    target: Locator | ElementHandle,
    isFileInput: boolean,
    stagedPaths: string[],
    timeoutMs: number,
  ): Promise<void> {
    if (isFileInput) {
      await target.setInputFiles(stagedPaths, { timeout: timeoutMs });
      return;
    }

    // Target is a button or custom upload trigger: click it while intercepting the file chooser.
    this.activeUploadFileChooserCount += 1;
    try {
      const chooserTimeout = Math.min(timeoutMs, 5_000);
      const [chooser] = await Promise.all([
        this.activePage.waitForEvent('filechooser', { timeout: chooserTimeout }),
        target.click({ timeout: timeoutMs }),
      ]);
      await chooser.setFiles(stagedPaths);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to upload via trigger element (no file picker opened): ${msg}`);
    } finally {
      this.activeUploadFileChooserCount = Math.max(0, this.activeUploadFileChooserCount - 1);
    }
  }

  private async guardUploadFiles(
    box: { x: number; y: number; width: number; height: number } | null,
    filePaths: string[],
  ): Promise<string[]> {
    if (!filePaths.length) throw new Error('setInputFiles requires at least one file path.');
    const uploadPolicy = this.options.config.security.uploads;
    if (uploadPolicy === 'deny') {
      throw new Error('File uploads are disabled by browser security policy.');
    }

    const staged: string[] = [];
    const allowedRoots = this.options.allowedUploadRoots ?? [];
    for (const rawPath of filePaths) {
      const absPath = isAbsolute(rawPath) ? resolve(rawPath) : resolve(allowedRoots[0] ?? process.cwd(), rawPath);
      const sensitiveReason = isSensitiveUploadPath(absPath);
      if (sensitiveReason) {
        this.recordBlocked('upload', 'SENSITIVE_UPLOAD_BLOCKED', sensitiveReason, this.safePageUrl());
        throw new Error(sensitiveReason);
      }
      if (this.options.uploadStaging && allowedRoots.length > 0) {
        staged.push(this.options.uploadStaging.stageFile(this.options.taskKey, absPath, allowedRoots));
      } else {
        staged.push(absPath);
      }
    }

    if (uploadPolicy === 'ask' && this.options.requestApproval) {
      const vp = this.options.liveHandle.getViewport();
      const summary = `Upload ${staged.length} file(s): ${filePaths.map((p) => p.split(/[\\/]/).pop()).join(', ')}`;
      const decision = this.normalizeApprovalOutcome(await this.options.requestApproval({
        operation: 'Upload files',
        destination: redactBrowserUrl(this.safePageUrl()),
        fingerprint: hashFingerprint(`upload:${staged.join('|')}:${this.safePageUrl()}`),
        summary,
        targetRect: normalizeRect(box, vp),
      }));
      if (decision === 'waiting') {
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
          'APPROVAL_WAITING',
          `Waiting for user approval: ${summary}`,
        ));
        throw this.pendingInterrupt!;
      }
      if (decision !== 'approved') throw new Error('User declined file upload.');
    }

    return staged;
  }

  private async handleVaultFill(credentialId: string, submit: boolean, isTotp: boolean): Promise<BrowserRpcResponse> {
    this.assertWritable(isTotp ? 'vault.fillTotp' : 'vault.fill');
    if (!this.options.vault) throw new Error('Browser Vault is not available in this session.');
    const currentUrl = this.safePageUrl();
    const currentOrigin = safeOrigin(currentUrl);
    if (!currentOrigin) throw new Error('Vault fill requires an active http(s) page.');

    const meta = this.options.vault.getMeta(credentialId);
    if (!meta) throw new Error(`Vault credential not found: ${credentialId}`);

    if (meta.policy === 'manual_only' || meta.sensitiveOrigin) {
      const reason = `Vault credential "${meta.label}" requires manual login (${meta.sensitiveOrigin ? 'sensitive/financial site' : 'manual_only'}).`;
      this.options.vault.recordAudit({
        action: 'denied',
        credentialId: meta.id,
        origin: currentOrigin,
        actorKind: 'agent',
        actorLabel: meta.label,
        conversationId: this.options.taskKey,
        outcome: 'denied',
        detail: meta.sensitiveOrigin ? 'Sensitive financial origin requires manual login' : 'Policy is manual_only',
      });
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt('TAKEOVER_REQUIRED', reason, {
        category: 'login',
        reason,
        url: redactBrowserUrl(currentUrl),
        title: await this.safePageTitle(),
      }));
      throw this.pendingInterrupt!;
    }

    if (meta.policy === 'ask') {
      if (!this.options.requestApproval) {
        const reason = `Vault credential "${meta.label}" requires user approval before autofill.`;
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt('TAKEOVER_REQUIRED', reason, {
          category: 'login',
          reason,
          url: redactBrowserUrl(currentUrl),
          title: await this.safePageTitle(),
        }));
        throw this.pendingInterrupt!;
      }
      const decision = this.normalizeApprovalOutcome(await this.options.requestApproval({
        operation: 'Fill saved login',
        destination: currentOrigin,
        fingerprint: `${credentialId}:${meta.updatedAt}`,
        summary: `Fill saved ${isTotp ? '2FA code' : 'login'} "${meta.label}" (${meta.usernameHint})`,
        vaultCredentialId: meta.id,
        allowAlwaysAuto: !meta.sensitiveOrigin,
      }));
      if (decision === 'waiting') {
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
          'APPROVAL_WAITING',
          `Waiting for user approval to fill saved ${isTotp ? '2FA code' : 'login'} "${meta.label}".`,
        ));
        throw this.pendingInterrupt!;
      }
      if (decision !== 'approved') {
        this.options.vault.recordAudit({
          action: 'denied',
          credentialId: meta.id,
          origin: currentOrigin,
          actorKind: 'agent',
          actorLabel: meta.label,
          conversationId: this.options.taskKey,
          outcome: 'denied',
          detail: 'User chose to sign in manually',
        });
        const reason = `User declined Vault autofill for "${meta.label}" and chose to sign in manually.`;
        this.triggerFatalInterrupt(new GuardedBrowserInterrupt('TAKEOVER_REQUIRED', reason, {
          category: 'login',
          reason,
          url: redactBrowserUrl(currentUrl),
          title: await this.safePageTitle(),
        }));
        throw this.pendingInterrupt!;
      }

      // Guard against TOCTOU: abort if the page navigated away or the credential changed during approval.
      const postOrigin = safeOrigin(this.safePageUrl());
      if (postOrigin !== currentOrigin) {
        throw new Error(`Page origin changed during Vault approval (${currentOrigin} -> ${postOrigin ?? 'unknown'}).`);
      }
      const refreshed = this.options.vault.getMeta(credentialId);
      if (!refreshed || refreshed.updatedAt !== meta.updatedAt || refreshed.policy === 'manual_only' || refreshed.sensitiveOrigin) {
        throw new Error(`Vault credential "${meta.label}" changed while waiting for approval. Re-verify before retrying.`);
      }
    }

    if (isTotp) {
      const generated = await this.options.vault.generateTotpForOriginAsync(credentialId, currentUrl);
      const fillResult = await this.options.liveHandle.fillTotpCode(
        currentOrigin,
        generated.code,
        submit ? { focusForSubmit: true } : undefined,
      );
      if (fillResult.filled) {
        this.getProtectedState().enter(currentUrl, [generated.code]);
      }
      this.options.vault.recordAudit({
        action: 'fill_totp',
        credentialId: meta.id,
        origin: currentOrigin,
        actorKind: 'agent',
        actorLabel: meta.label,
        conversationId: this.options.taskKey,
        outcome: fillResult.filled ? 'ok' : 'error',
        detail: fillResult.filled ? 'Filled via isolated world' : 'No OTP field matched',
      });
      if (submit && fillResult.filled) {
        await this.activePage.keyboard.press('Enter').catch(() => {});
        await this.verifyPostActionUrl();
      }
      return this.ok({ filled: fillResult.filled, expiresInSeconds: generated.remainingSeconds });
    }

    const resolved = await this.options.vault.resolveSecretForOriginAsync(credentialId, currentUrl);
    const fillResult = await this.options.liveHandle.fillCredentials(
      currentOrigin,
      {
        username: resolved.secret.username,
        password: resolved.secret.password,
      },
      submit ? { focusForSubmit: true } : undefined,
    );
    if (fillResult.filledUsername || fillResult.filledPassword) {
      const protectedVals = [
        ...(fillResult.filledPassword ? [resolved.secret.password] : []),
        ...(fillResult.filledUsername ? [resolved.secret.username] : []),
      ];
      this.getProtectedState().enter(currentUrl, protectedVals);
    }
    this.options.vault.recordAudit({
      action: 'fill_password',
      credentialId: meta.id,
      origin: currentOrigin,
      actorKind: 'agent',
      actorLabel: meta.label,
      conversationId: this.options.taskKey,
      outcome: (fillResult.filledUsername || fillResult.filledPassword) ? 'ok' : 'error',
      detail: `username=${fillResult.filledUsername}, password=${fillResult.filledPassword}`,
    });
    if (submit && (fillResult.filledPassword || fillResult.filledUsername)) {
      await this.activePage.keyboard.press('Enter').catch(() => {});
      await this.verifyPostActionUrl();
    }
    return this.ok({
      filledUsername: fillResult.filledUsername,
      filledPassword: fillResult.filledPassword,
    });
  }

  private async emitOverlayForLocator(locator: Locator, label: string, ripple: boolean, timeoutMs?: number): Promise<void> {
    if (!this.options.liveHandle.hasActiveOverlayConsumer()) {
      this.options.liveHandle.emitOverlay({
        phase: 'acting',
        label,
        targetRect: null,
        ripple,
      });
      return;
    }
    const box = await locator.boundingBox({ timeout: timeoutMs ? Math.min(timeoutMs, 2_000) : 2_000 }).catch(() => null);
    if (!box) return;
    this.options.liveHandle.emitOverlay({
      phase: 'acting',
      label,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      targetRect: box,
      ripple,
    });
  }

  private emitOverlayPoint(x: number, y: number, label: string, ripple: boolean): void {
    this.options.liveHandle.emitOverlay({
      phase: 'acting',
      label,
      x,
      y,
      targetRect: null,
      ripple,
    });
  }

  private assertWritable(op: string): void {
    if (this.options.attachedTabConstraint?.readOnly) {
      throw new Error(`Operation "${op}" is not allowed on a read-only attached tab.`);
    }
  }

  private assertActiveAndEpoch(): void {
    if (this.pendingInterrupt) throw this.pendingInterrupt;
    if (this.currentAbort?.signal.aborted) {
      throw new GuardedBrowserInterrupt('ABORTED', 'Browser script execution was aborted.');
    }
    const currentEpoch = this.options.getControlEpoch?.() ?? this.currentStartEpoch;
    if (currentEpoch !== this.currentStartEpoch) {
      this.triggerFatalInterrupt(new GuardedBrowserInterrupt(
        'ABORTED',
        'Control epoch changed (user took over or stopped the browser session).',
      ));
      throw this.pendingInterrupt!;
    }
  }

  private triggerFatalInterrupt(interrupt: GuardedBrowserInterrupt): void {
    if (!this.pendingInterrupt) {
      this.pendingInterrupt = interrupt;
    }
    this.currentAbort?.abort(interrupt);
  }

  private registerPage(page: Page): string {
    const existing = this.pageIds.get(page);
    if (existing) return existing;
    const id = `tab-${this.nextTabCounter++}`;
    this.pageIds.set(page, id);
    this.pages.set(id, page);

    if (typeof page.opener === 'function') {
      void page.opener().then((opener) => {
        if (!opener) return;
        const openerId = this.pageIds.get(opener);
        if (openerId) this.tabOpeners.set(page, openerId);
      }).catch(() => {});
    }

    page.on('response', (res) => {
      const req = res.request();
      const rawUrl = res.url();
      if (req.isNavigationRequest() && res.frame() === page.mainFrame()) {
        this.mainDocHttpStatus.set(page, res.status());
      }
      const method = req.method();
      const headers = res.headers();
      const contentType = headers['content-type'] ?? '';
      const pageUrl = this.safePageUrl(page);
      if (page === this.activePage && isSameSiteUrl(rawUrl, pageUrl)) {
        this.writeGuard.onHttpRequest(method, rawUrl, res.status());
      }
      const contentLength = Number(headers['content-length'] ?? '0');
      const canLazyBuffer = !this.getProtectedState(page).isActive(this.safePageUrl(page))
        && isBufferableNetworkResponse(rawUrl, contentType)
        && (!Number.isFinite(contentLength) || contentLength <= MAX_NETWORK_BODY_BYTES);
      const entry: InternalNetworkEntry = {
        url: redactBrowserUrl(rawUrl),
        method,
        status: res.status(),
        resourceType: req.resourceType(),
        ...(contentType ? { contentType: contentType.split(';')[0]?.trim() } : {}),
        failed: res.status() >= 400,
        timestamp: Date.now(),
        ...(canLazyBuffer ? { rawResponse: res, rawContentType: contentType } : { bodyHydrated: true }),
      };
      if (canLazyBuffer) {
        this.bufferedResponseRefs += 1;
      }
      this.pushNetwork(entry);
    });
    page.on('requestfailed', (req) => {
      this.pushNetwork({
        url: redactBrowserUrl(req.url()),
        method: req.method(),
        resourceType: req.resourceType(),
        failed: true,
        timestamp: Date.now(),
      });
    });
    this.inflightTracker.attach(page);
    page.on('dialog', (dialog) => {
      const message = dialog.message().slice(0, 200);
      const type = dialog.type();
      this.dialogSeq += 1;
      this.capturedDialogs.push({
        type,
        message,
        action: 'dismissed',
        timestamp: Date.now(),
      });
      if (this.capturedDialogs.length > 30) {
        this.capturedDialogs.splice(0, this.capturedDialogs.length - 30);
      }
      void dialog.dismiss().catch(() => {});
    });
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text().replace(/\s+/g, ' ').trim().slice(0, 160);
      if (!text) return;
      this.consoleErrorSeq += 1;
      this.capturedConsoleErrors.push(text);
      if (this.capturedConsoleErrors.length > 30) {
        this.capturedConsoleErrors.splice(0, this.capturedConsoleErrors.length - 30);
      }
    });
    page.on('download', (download) => {
      const filename = download.suggestedFilename().trim().slice(0, 120);
      if (!filename) return;
      this.downloadSeq += 1;
      this.capturedDownloads.push(filename);
      if (this.capturedDownloads.length > 20) {
        this.capturedDownloads.splice(0, this.capturedDownloads.length - 20);
      }
    });
    // Attaching a filechooser listener automatically suppresses the OS native file dialog
    // so stray clicks never pop up system pickers over the user's desktop.
    page.on('filechooser', () => {
      if (this.activeUploadFileChooserCount > 0) return;
      this.blockedFileChooserSeq += 1;
    });
    page.on('close', () => {
      const openerTabId = this.tabOpeners.get(page);
      this.pages.delete(id);
      if (this.activePage === page) {
        const openerPage = openerTabId ? this.pages.get(openerTabId) : undefined;
        const next = (openerPage && !openerPage.isClosed())
          ? openerPage
          : [...this.pages.values()].find((p) => !p.isClosed());
        if (next) {
          this.activePage = next;
          this.activeOrigin = safeOrigin(this.safePageUrl(next));
          void this.options.liveHandle.syncActivePage?.();
        } else if (!this.closed) {
          this.markClosed();
          this.options.onAllPagesClosed?.();
        }
      }
    });
    if (this.usingDocumentCdpGuard) {
      void this.attachDocumentCdpGuard(page).catch(() => {});
    }
    return id;
  }

  private pushNetwork(entry: InternalNetworkEntry): void {
    this.networkSeq += 1;
    this.networkLog.push(entry);
    if (this.networkLog.length > MAX_NETWORK_LOG) {
      const evicted = this.networkLog.splice(0, this.networkLog.length - MAX_NETWORK_LOG);
      for (const item of evicted) {
        if (item.rawResponse) {
          item.rawResponse = undefined;
          item.rawContentType = undefined;
          this.bufferedResponseRefs = Math.max(0, this.bufferedResponseRefs - 1);
        }
      }
    }
    if (this.bufferedResponseRefs > MAX_BUFFERED_RESPONSE_REFS) {
      for (const item of this.networkLog) {
        if (this.bufferedResponseRefs <= MAX_BUFFERED_RESPONSE_REFS) break;
        if (item.rawResponse) {
          item.rawResponse = undefined;
          item.rawContentType = undefined;
          item.bodyHydrated = true;
          this.bufferedResponseRefs -= 1;
        }
      }
    }
  }

  private recordSuccess(
    action: 'navigate' | 'click' | 'fill' | 'observe' | 'history',
    risk: 'read' | 'draft',
    url: string,
    title = '',
  ): void {
    const tabId = this.getActiveTabId() ?? 'tab-1';
    this.options.hostFacts?.recordAction(this.options.taskKey, {
      sessionId: this.options.sessionId,
      driverKind: this.options.driverKind,
      input: { action, ...(action === 'navigate' ? { url } : {}) } as never,
      result: {
        ok: true,
        receipt: {
          action,
          risk,
          durationMs: 0,
          verified: true,
          observation: {
            sessionId: this.options.sessionId,
            tabId,
            revision: 1,
            documentId: 'doc',
            url,
            title,
            nodes: [],
            changes: { added: [], changed: [], removed: [] },
          },
        },
      },
    });
  }

  private recordBlocked(action: string, code: string, message: string, url: string): void {
    this.options.hostFacts?.recordAction(this.options.taskKey, {
      sessionId: this.options.sessionId,
      driverKind: this.options.driverKind,
      input: { action: 'navigate', url: redactBrowserUrl(url) } as never,
      result: { ok: false, error: { code, message, retryable: false } } as never,
    });
    void action;
  }

  private ok(value: unknown): BrowserRpcResponse {
    const currentUrl = this.safePageUrl();
    const safeValue = this.getProtectedState().redactOutput(value, currentUrl);
    return {
      value: safeValue,
      url: redactBrowserUrl(currentUrl),
    };
  }

  safePageUrl(page: Page = this.activePage): string {
    try {
      return page.isClosed() ? 'about:blank' : page.url();
    } catch {
      return 'about:blank';
    }
  }

  async safePageTitle(page: Page = this.activePage): Promise<string> {
    try {
      if (page.isClosed()) return '';
      return await raceWithTimeout(page.title(), 3_000, 'page.title');
    } catch {
      return '';
    }
  }

  markClosed(): void {
    this.closed = true;
    this.options.context.off?.('page', this.onContextPage);
    for (const page of this.pages.values()) {
      const cdp = this.documentGuardSessions.get(page);
      if (cdp) {
        this.documentGuardSessions.delete(page);
        void cdp.detach().catch(() => {});
      }
    }
  }

  private async probeLoginFormHints(): Promise<BrowserLoginFormHints | undefined> {
    if (this.activePage.isClosed()) return undefined;
    try {
      return await this.activePage.evaluate(() => {
        type AnyNode = {
          nodeType?: number;
          tagName?: string;
          disabled?: boolean;
          readOnly?: boolean;
          hidden?: boolean;
          type?: string;
          name?: string;
          id?: string;
          placeholder?: string;
          parentElement?: AnyNode | null;
          shadowRoot?: { querySelectorAll?: (s: string) => Iterable<AnyNode> } | null;
          contentDocument?: {
            body?: { innerText?: string };
            querySelectorAll?: (s: string) => Iterable<AnyNode>;
            defaultView?: { getComputedStyle?: (el: unknown) => { display?: string; visibility?: string; opacity?: string } };
          } | null;
          ownerDocument?: {
            defaultView?: { getComputedStyle?: (el: unknown) => { display?: string; visibility?: string; opacity?: string } };
          };
          getAttribute?: (n: string) => string | null;
          getBoundingClientRect?: () => { width: number; height: number };
        };
        const g = globalThis as unknown as {
          document?: {
            body?: { innerText?: string };
            querySelectorAll?: (s: string) => Iterable<AnyNode>;
          };
          getComputedStyle?: (el: unknown) => { display?: string; visibility?: string; opacity?: string };
        };
        const doc = g.document;
        if (!doc?.querySelectorAll) return undefined;
        const isVisible = (el: AnyNode): boolean => {
          if (el.disabled || el.readOnly) return false;
          const ownWin = el.ownerDocument?.defaultView || g;
          const ownStyle = ownWin.getComputedStyle?.(el);
          if (ownStyle && (ownStyle.visibility === 'hidden' || ownStyle.display === 'none' || Number(ownStyle.opacity) === 0)) return false;
          let cur: AnyNode | null | undefined = el;
          while (cur && cur.nodeType === 1) {
            if (cur.hidden) return false;
            const win: { getComputedStyle?: (node: unknown) => { display?: string; visibility?: string; opacity?: string } } = cur.ownerDocument?.defaultView || g;
            const st = win.getComputedStyle?.(cur);
            if (st && (st.display === 'none' || Number(st.opacity) === 0)) return false;
            cur = cur.parentElement;
          }
          const rect = el.getBoundingClientRect?.();
          return Boolean(rect && rect.width >= 4 && rect.height >= 4);
        };
        let hasPasswordInput = false;
        let hasOtpInput = false;
        const otpRe = /one-time-code|otp|totp|2fa|mfa|verify|verification|验证码|动态码|动态口令/i;
        const scanRoot = (root: { querySelectorAll?: (s: string) => Iterable<AnyNode> }, depth: number) => {
          if (!root?.querySelectorAll || depth > 5) return;
          for (const el of root.querySelectorAll('*')) {
            const tag = (el.tagName || '').toUpperCase();
            if (tag === 'INPUT' && isVisible(el)) {
              const type = (el.getAttribute?.('type') || el.type || 'text').toLowerCase();
              const ac = (el.getAttribute?.('autocomplete') || '').toLowerCase();
              const meta = [el.name, el.id, el.placeholder, el.getAttribute?.('aria-label'), ac].filter(Boolean).join(' ');
              if (ac.includes('one-time-code') || otpRe.test(meta)) {
                hasOtpInput = true;
              } else if (type === 'password') {
                hasPasswordInput = true;
              }
            }
            if (el.shadowRoot) scanRoot(el.shadowRoot, depth + 1);
            if (tag === 'IFRAME' && isVisible(el)) {
              try {
                if (el.contentDocument) scanRoot(el.contentDocument, depth + 1);
              } catch {
                // Ignore cross-origin iframes.
              }
            }
          }
        };
        scanRoot(doc, 0);
        const text = (doc.body?.innerText || '').slice(0, 2000);
        const hasQrLoginCue = /扫码登录|二维码登录|扫描二维码|scan.*qr|qr.*login|微信扫码|app扫码/i.test(text);
        return { hasPasswordInput, hasOtpInput, hasQrLoginCue };
      });
    } catch {
      return undefined;
    }
  }

  private maxSnapshotChars(): number {
    const configured = this.options.config.observation?.maxCharacters;
    if (typeof configured === 'number' && Number.isFinite(configured) && configured >= 1_000) {
      return Math.min(configured, 50_000);
    }
    return MAX_SNAPSHOT_CHARS;
  }
}

function hashFingerprint(raw: string): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function isSameSiteUrl(a: string, b: string): boolean {
  try {
    const ha = new URL(a).hostname.toLowerCase();
    const hb = new URL(b).hostname.toLowerCase();
    if (ha === hb) return true;
    const base = (host: string) => {
      const parts = host.split('.');
      return parts.length >= 2 ? parts.slice(-2).join('.') : host;
    };
    return base(ha) === base(hb);
  } catch {
    return false;
  }
}

function serializeEvalArg(value: unknown, depth = 0): string {
  if (depth > 10 || value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'NaN';
    if (!Number.isFinite(value)) return value > 0 ? 'Infinity' : '-Infinity';
    if (Object.is(value, -0)) return '-0';
    return String(value);
  }
  if (value instanceof RegExp) {
    return `new RegExp(${JSON.stringify(value.source)}, ${JSON.stringify(value.flags)})`;
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? `new Date(${ms})` : 'new Date(NaN)';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => serializeEvalArg(item, depth + 1)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => `${JSON.stringify(k)}:${serializeEvalArg(v, depth + 1)}`);
    return `{${entries.join(',')}}`;
  }
  return 'undefined';
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n… [truncated ${text.length - maxChars} chars]`;
}

function redactEvalResult(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map((item) => redactEvalResult(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(password|passwd|secret|token|cookie|authorization)$/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactEvalResult(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}
