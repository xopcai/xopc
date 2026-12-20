import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

import type {
  BrowserActionInput,
  BrowserControlResult,
  BrowserObservation,
  BrowserRiskLevel,
  BrowserSequenceInput,
  BrowserTarget,
  ManagedViewportPreset,
} from '@xopcai/browser-control-contract';

import { getSecretRefInjection, markSecretRefsUnused } from '../../agent/tools/executor.js';
import type { Config } from '../../config/schema.js';
import { BrowserHostFactsLedger, type BrowserHostFacts } from '../host-facts.js';
import { BrowserWriteGuard, currentBrowserWriteGuard } from './write-guard.js';
import { resolveBrowserRuntimeProfile, type BrowserRuntimeProfile } from './browser-profile.js';
import { checkPostRedirectUrl, assertBrowserUrlAllowed, containsApiKeyPattern, evaluateDomainPolicy } from '../url-policy.js';
import { BrowserUploadStaging, isPathWithinAllowedRoots, isSensitiveUploadPath } from '../upload-staging.js';
import type { BrowserDriver, BrowserOverlayStatus, BrowserPrimitiveInput, ManagedBrowserLiveHandle } from '../drivers/browser-driver.js';
import {
  classifyGroundedPointRisk,
  evaluateCheckedClick,
  type RefusedVisualClickSpot,
} from '../drivers/point-guard.js';
import { classifyBrowserRisk, classifyVisualTargetRisk } from '../policy/browser-policy.js';
import { BrowserScriptRepl } from '../repl/browser-script-repl.js';
import { verifyBrowserExpectation } from '../verification/expectation.js';
import type { BrowserActionApproval } from '../browser-approval.js';
import type { BrowserVaultService } from '../vault/browser-vault.js';
import { BrowserVaultError } from '../vault/browser-vault.js';
import {
  locateVisualTarget,
  readVisualContent,
  type VisualGrounderFn,
  type VisualGroundingResult,
  type VisualReaderFn,
} from '../vision/visual-grounder.js';

export interface BrowserRuntimeOptions {
  getConfig: () => Config['browser'];
  createDriver: () => Promise<BrowserDriver>;
  /** Optional fingerprint for the active driver configuration; when it changes while idle, the cached driver is recycled. */
  getDriverKey?: () => string;
  allowedUploadRoots?: string[];
  uploadStaging?: BrowserUploadStaging;
  requireStagedUploads?: boolean;
  canRestoreSetupSession?: (taskKey: string, sessionId: string) => boolean;
  isTrustedSetupUrl?: (taskKey: string, url: string) => boolean;
  emit?: (type: string, payload: unknown) => void;
  publishPreview?: (taskKey: string, source?: {
    endpointId: string; browserSessionId: string; tabId: number; origin: string; documentId: string;
  }) => void;
  publishManagedLive?: (taskKey: string, source?: {
    browserSessionId: string; handle: ManagedBrowserLiveHandle; url: string; title: string; driver?: BrowserActivityDriver; actionLabel?: string;
  }) => void;
  isSessionPinned?: (taskKey: string) => boolean;
  isHumanControlled?: (taskKey: string) => boolean;
  resolveTarget?: (taskKey: string) => BrowserTarget | undefined;
  attachedMode?: (taskKey: string) => 'read' | 'act' | undefined;
  preferExtension?: () => boolean;
  isElectronManaged?: () => boolean;
  resolvePreferredViewport?: (taskKey: string) => ManagedViewportPreset | undefined;
  retainSessionsUntilStopped?: boolean;
  /** Optional custom visual grounder override for `click_visual` / `hover_visual` / `drag_visual`. */
  visualGrounder?: VisualGrounderFn;
  /** Optional custom visual reader override for `visual_read` (defaults to `readVisualContent`). */
  visualReader?: VisualReaderFn;
  /** Optional full app config resolver for visual grounder model routing. */
  getAppConfig?: () => Config | undefined;
  requestNavigationApproval?: (taskKey: string, observation: BrowserObservation, destination: string) => Promise<'approved' | 'waiting' | 'denied'>;
  requestActionApproval?: (taskKey: string, observation: BrowserObservation, action: BrowserActionApproval) => Promise<'approved' | 'waiting' | 'denied'>;
}

interface RuntimeSession {
  writes?: BrowserWriteGuard;
  id: string;
  taskKey: string;
  observation?: BrowserObservation;
  boundTarget?: BrowserTarget;
  lastRefusedVisualClick?: RefusedVisualClickSpot;
  lastUsedAt: number;
  closing?: Promise<void>;
}

export class BrowserRuntime {
  readonly supportsUserTakeover: boolean = true;
  private driver: BrowserDriver | null = null;
  private driverKey: string | null = null;
  private connecting?: Promise<BrowserDriver>;
  private readonly opening = new Map<string, Promise<RuntimeSession>>();
  private readonly pendingSessionTaskKeys = new Map<string, string>();
  private sessionsByTask = new Map<string, RuntimeSession>();
  private readonly activeActions = new Map<string, Promise<unknown>>();
  private readonly pinnedTasks = new Set<string>();
  private readonly humanControlledTasks = new Set<string>();
  private readonly hostFacts = new BrowserHostFactsLedger();
  private readonly scriptRepl = new BrowserScriptRepl();

  constructor(private readonly options: BrowserRuntimeOptions) {}

  beginHostAudit(taskKey: string): void {
    this.hostFacts.beginAudit(taskKey);
  }

  getHostFacts(taskKey: string): BrowserHostFacts | undefined {
    return this.hostFacts.snapshot(taskKey);
  }

  recordTakeover(taskKey: string, event: { browserSessionId: string; reason: string; url: string }): void {
    this.hostFacts.recordTakeover(taskKey, event);
    this.options.emit?.('browser.assistance.required', { conversationId: taskKey, ...event });
  }

  getUploadStaging(): BrowserUploadStaging | undefined {
    return this.options.uploadStaging;
  }

  pinSession(taskKey: string): void {
    this.pinnedTasks.add(taskKey);
  }

  unpinSession(taskKey: string): void {
    this.pinnedTasks.delete(taskKey);
  }

  setHumanControlled(taskKey: string, controlled: boolean): void {
    if (controlled) this.humanControlledTasks.add(taskKey);
    else this.humanControlledTasks.delete(taskKey);
  }

  getSessionId(taskKey: string): string | undefined {
    return this.sessionsByTask.get(taskKey)?.id;
  }

  getTaskKeyForSession(sessionId: string): string | undefined {
    const pending = this.pendingSessionTaskKeys.get(sessionId);
    if (pending) return pending;
    for (const [taskKey, session] of this.sessionsByTask) {
      if (session.id === sessionId) return taskKey;
    }
    return undefined;
  }

  getLastObservationForTask(taskKey: string): BrowserObservation | undefined {
    return this.sessionsByTask.get(taskKey)?.observation;
  }

  getActivityDriver(): BrowserActivityDriver | undefined {
    return this.driver?.activityDriver ?? this.driver?.kind;
  }

  getNativeSomMode(): 'auto' | 'always' | 'never' {
    try {
      return this.options.getConfig()?.observation?.nativeSom ?? 'auto';
    } catch {
      return 'auto';
    }
  }

  describeProfile(taskKey?: string): BrowserRuntimeProfile {
    const target = taskKey ? this.options.resolveTarget?.(taskKey) : undefined;
    let configuredDriver: 'playwright' | 'extension' | 'cdp' | 'remote' | undefined;
    try {
      configuredDriver = this.options.getConfig()?.driver?.kind;
    } catch {
      configuredDriver = undefined;
    }
    const preferExtension = !this.driver
      && (configuredDriver === 'playwright' || configuredDriver === 'extension')
      && this.options.preferExtension?.() === true;
    const effectiveConfiguredDriver = preferExtension ? 'extension' : configuredDriver;
    return resolveBrowserRuntimeProfile({
      driverKind: this.driver?.kind,
      activityDriver: this.getActivityDriver(),
      configuredDriver: effectiveConfiguredDriver,
      target,
      attachedMode: taskKey && target?.kind === 'attached_tab' ? this.options.attachedMode?.(taskKey) : undefined,
      isElectronManaged: !this.driver && !preferExtension && (configuredDriver === 'playwright' || configuredDriver === 'extension')
        && this.options.isElectronManaged?.(),
      supportsUserTakeover: this.supportsUserTakeover,
    });
  }

  getLiveHandle(taskKey: string): ManagedBrowserLiveHandle | undefined {
    const session = this.sessionsByTask.get(taskKey);
    if (!session || session.closing || session.boundTarget?.kind === 'attached_tab') return undefined;
    return this.driver?.getLiveHandle?.(session.id);
  }

  getExtensionAssistanceTarget(taskKey: string): { endpointId: string; tabId: number; origin: string } | undefined {
    const session = this.sessionsByTask.get(taskKey);
    if (!session?.observation || this.driver?.kind !== 'extension') return undefined;
    const endpointId = this.driver.previewEndpoint?.(session.id);
    const tabId = Number(session.observation.tabId);
    const origin = parseHttpOrigin(session.observation.url);
    if (endpointId && origin && Number.isSafeInteger(tabId) && tabId > 0) return { endpointId, tabId, origin };
    return undefined;
  }

  getEmbeddedAssistanceTarget(): { tabId: string; origin: string; grantId: string } | undefined {
    return undefined;
  }

  async waitForIdle(taskKey: string, timeoutMs = 5_000): Promise<void> {
    const active = this.activeActions.get(taskKey);
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        active.catch(() => {}),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('A browser action is still in progress. Try taking over again.')), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async execute(taskKey: string, input: BrowserActionInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled && input.action !== 'close') {
      markSecretRefsUnused('all');
      return failure('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    }
    if (signal?.aborted) {
      markSecretRefsUnused('all');
      return failure('ABORTED', 'Operation was aborted.');
    }
    if (input.action !== 'close' && (this.humanControlledTasks.has(taskKey) || this.options.isHumanControlled?.(taskKey))) {
      markSecretRefsUnused('all');
      return failure('INVALID_INPUT', 'The user currently controls this browser session. Wait for explicit handback before continuing.');
    }
    const current = this.sessionsByTask.get(taskKey);
    if (input.action === 'close' && !current && !input.sessionId && !this.opening.has(taskKey)) {
      // An idempotent close must not launch a browser or acquire a new tab.
      return { ok: true, receipt: { action: 'close', risk: 'read', durationMs: 0, verified: true } };
    }
    const boundTarget = current?.boundTarget;
    const resolvedTarget = input.action === 'close' && current
      ? boundTarget : this.options.resolveTarget?.(taskKey);
    if (boundTarget && input.action !== 'close'
      && !isDeepStrictEqual(resolvedTarget, boundTarget)) {
      markSecretRefsUnused('all');
      return failure('SESSION_NOT_FOUND', 'The bound browser target changed. Restore the original binding or close this session before switching.');
    }
    if (input.action === 'run_script') {
      const scriptTarget = input.target ?? resolvedTarget;
      const existingSession = this.sessionsByTask.get(taskKey);
      const outcome = await this.scriptRepl.run({
        taskKey,
        sessionId: input.sessionId ?? existingSession?.id,
        input,
        initialObservation: existingSession?.observation,
        executeStep: (stepInput, stepSignal) => this.execute(
          taskKey,
          scriptTarget && !stepInput.target ? { ...stepInput, target: scriptTarget } : stepInput,
          stepSignal,
        ),
        executeClickVisual: (visualReq, stepSignal) => this.executeClickVisual(taskKey, visualReq, stepSignal),
        executeVisualRead: (readReq, stepSignal) => this.executeVisualRead(taskKey, readReq, stepSignal),
        executeMapTabs: (mapReq, stepSignal) => this.executeMapTabs(taskKey, mapReq, stepSignal),
        signal,
      });
      if (outcome.result.ok && outcome.result.receipt.scriptResult?.stepsExecuted === 0) {
        const session = this.sessionsByTask.get(taskKey);
        if (session && this.driver) {
          this.hostFacts.recordAction(taskKey, {
            sessionId: session.id,
            driverKind: this.driver.kind,
            input,
            result: outcome.result,
          });
        }
      }
      return this.constrainResult(outcome.result);
    }
    const target = input.target ?? boundTarget ?? resolvedTarget;
    const effectiveInput = target ? { ...input, target } : input;
    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, effectiveInput.sessionId);
      if (session && resolvedTarget) session.boundTarget ??= resolvedTarget;
      if (!session || session.closing) {
        markSecretRefsUnused('all');
        return failure('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      }
      driver = await this.getDriver();
    } catch (error) {
      markSecretRefsUnused('all');
      return failureFromError(error, signal);
    }
    session.lastUsedAt = Date.now();
    const previousOrigin = parseHttpOrigin(session.observation?.url);

    if (effectiveInput.target?.kind === 'attached_tab') {
      this.options.publishPreview?.(taskKey);
    } else if (input.action !== 'close') {
      const initialLiveHandle = driver.getLiveHandle?.(session.id);
      if (initialLiveHandle) {
        this.options.publishManagedLive?.(taskKey, {
          browserSessionId: session.id,
          driver: this.getActivityDriver(),
          handle: initialLiveHandle,
          url: initialLiveHandle.getUrl() || session.observation?.url || (input.action === 'navigate' ? input.url : ''),
          title: session.observation?.title || '',
          actionLabel: formatLiveActionLabel(input),
        });
      }
    }
    this.options.emit?.('browser.action.started', { sessionId: session.id, action: input.action });
    const pinned = this.pinnedTasks.has(taskKey) || this.options.isSessionPinned?.(taskKey) === true;
    const actionPromise = (async (): Promise<BrowserControlResult> => {
      try {
        const raw = driver.abortClosesSession && !pinned && signal && input.action !== 'close'
          ? await this.dispatchCancellable(driver, session, effectiveInput, signal)
          : await this.dispatch(driver, session, effectiveInput, signal);
        return this.constrainResult(raw);
      } catch (error) {
        return failureFromError(error, signal);
      }
    })();
    this.activeActions.set(taskKey, actionPromise);
    let result: BrowserControlResult;
    try {
      result = await actionPromise;
    } finally {
      if (this.activeActions.get(taskKey) === actionPromise) this.activeActions.delete(taskKey);
    }

    this.hostFacts.recordAction(taskKey, {
      sessionId: session.id,
      driverKind: driver.kind,
      input: effectiveInput,
      result,
    });

    if (result.ok) {
      if (result.receipt.observation) {
        const obs = result.receipt.observation;
        const nextOrigin = parseHttpOrigin(obs.url);
        if (previousOrigin && nextOrigin && previousOrigin !== nextOrigin) {
          this.options.uploadStaging?.clearTaskUploads(taskKey);
        }
        if (obs.visual && !obs.siteIssue && this.options.uploadStaging) {
          try {
            const savedPath = this.options.uploadStaging.saveScreenshotArtifact(taskKey, obs.visual, obs.revision);
            result.receipt.screenshotPath = savedPath;
            this.hostFacts.recordArtifact(taskKey, {
              kind: 'screenshot',
              path: savedPath,
              origin: nextOrigin,
            });
          } catch {
            // Non-fatal: continue returning observation even if artifact save fails.
          }
        }
        if (obs.downloads?.length) {
          for (const download of obs.downloads) {
            if (download.failed) continue;
            this.hostFacts.recordArtifact(taskKey, {
              kind: 'download',
              path: download.path,
              filename: download.filename,
              origin: nextOrigin,
            });
          }
        }
        session.observation = obs;
        const endpointId = driver.previewEndpoint?.(session.id);
        const tabId = Number(session.observation.tabId);
        const page = URL.parse(session.observation.url);
        if (endpointId && effectiveInput.target?.kind !== 'attached_tab') {
          if (Number.isSafeInteger(tabId) && tabId >= 0 && page && (page.protocol === 'http:' || page.protocol === 'https:')) {
            this.options.publishPreview?.(taskKey, {
              endpointId, browserSessionId: session.id, tabId, origin: page.origin, documentId: obs.documentId,
            });
          } else {
            this.options.publishPreview?.(taskKey);
          }
        }
        const liveHandle = driver.getLiveHandle?.(session.id);
        if (liveHandle && effectiveInput.target?.kind !== 'attached_tab') {
          this.options.publishManagedLive?.(taskKey, {
            browserSessionId: session.id,
            driver: this.getActivityDriver(),
            handle: liveHandle,
            url: session.observation.url,
            title: session.observation.title,
            actionLabel: formatLiveActionLabel(input),
          });
        }
      }
      this.options.emit?.('browser.action.completed', { sessionId: session.id, receipt: withoutVisual(result.receipt) });
      if (result.receipt.observation) {
        this.options.emit?.('browser.observation.created', withoutVisual(result.receipt.observation));
      }
    } else if ('error' in result) {
      if (result.error.observation) {
        session.observation = result.error.observation;
        const liveHandle = driver.getLiveHandle?.(session.id);
        if (liveHandle && effectiveInput.target?.kind !== 'attached_tab') {
          this.options.publishManagedLive?.(taskKey, {
            browserSessionId: session.id,
            driver: this.getActivityDriver(),
            handle: liveHandle,
            url: session.observation.url,
            title: session.observation.title,
            actionLabel: formatLiveActionLabel(input),
          });
        }
      }
      this.options.emit?.('browser.session.failed', { sessionId: session.id, error: result.error });
    }
    return result;
  }

  hasSessions(): boolean { return this.sessionsByTask.size > 0; }

  async setOverlayStatus(taskKey: string, status: BrowserOverlayStatus): Promise<void> {
    if (this.options.getConfig().subagent?.thinkingOverlay === false && status.phase !== 'idle') return;
    const session = this.sessionsByTask.get(taskKey);
    if (!session || session.closing || !this.driver?.setOverlayStatus) return;
    await this.driver.setOverlayStatus(session.id, status).catch(() => {});
  }

  async shutdown(): Promise<void> {
    await Promise.allSettled(this.opening.values());
    await this.connecting?.catch(() => {});
    for (const taskKey of this.sessionsByTask.keys()) {
      this.options.publishManagedLive?.(taskKey, undefined);
      this.options.uploadStaging?.clearTaskUploads(taskKey);
    }
    await this.driver?.disconnect();
    this.driver = null;
    this.driverKey = null;
    this.sessionsByTask.clear();
    this.pinnedTasks.clear();
    this.humanControlledTasks.clear();
    this.hostFacts.clearAll();
    this.scriptRepl.clearAll();
  }

  async closeTaskSession(taskKey: string, target?: BrowserTarget): Promise<void> {
    await this.opening.get(taskKey)?.catch(() => {});
    const session = this.sessionsByTask.get(taskKey);
    if (!session) return;
    await this.closeSession(session, target);
  }

  private closeSession(session: RuntimeSession, target?: BrowserTarget): Promise<void> {
    return session.closing ??= Promise.resolve().then(async () => {
      this.options.publishPreview?.(session.taskKey);
      this.options.publishManagedLive?.(session.taskKey, undefined);
      this.options.uploadStaging?.clearTaskUploads(session.taskKey);
      this.pinnedTasks.delete(session.taskKey);
      this.humanControlledTasks.delete(session.taskKey);
      this.scriptRepl.clearTaskState(session.taskKey);
      await this.driver?.closeSession(session.id, session.boundTarget ?? target);
      if (this.sessionsByTask.get(session.taskKey) === session) this.sessionsByTask.delete(session.taskKey);
      this.options.emit?.('browser.session.closed', { sessionId: session.id });
    }).catch((error: unknown) => {
      session.closing = undefined;
      throw error;
    });
  }

  private async dispatchCancellable(
    driver: BrowserDriver, session: RuntimeSession, input: BrowserActionInput, signal: AbortSignal,
  ): Promise<BrowserControlResult> {
    const cancel = async () => {
      try {
        await this.closeSession(session, input.target);
        return failure('ABORTED', 'Operation was aborted and its browser session was closed.');
      } catch {
        return failure('DRIVER_UNAVAILABLE', 'Browser cancellation cleanup could not be confirmed.');
      }
    };
    if (signal.aborted) return cancel();
    let removeAbortListener: (() => void) | undefined;
    const cancelled = new Promise<BrowserControlResult>((resolve) => {
      const onAbort = () => { void cancel().then(resolve); };
      signal.addEventListener('abort', onAbort, { once: true });
      removeAbortListener = () => signal.removeEventListener('abort', onAbort);
    });
    try {
      const result = await Promise.race([this.dispatch(driver, session, input, signal), cancelled]);
      return signal.aborted ? await cancelled : result;
    } catch (error) {
      if (signal.aborted) return await cancelled;
      throw error;
    } finally {
      removeAbortListener?.();
    }
  }

  private async dispatch(
    driver: BrowserDriver,
    session: RuntimeSession,
    input: BrowserActionInput,
    signal?: AbortSignal,
    secretValuePath = 'value',
  ): Promise<BrowserControlResult> {
    if (
      input.action === 'live_frame'
      || input.action === 'live_input'
      || input.action === 'live_focus'
      || input.action === 'live_vault_fill'
      || input.action === 'live_viewport'
      || input.action === 'live_focus_tab'
    ) {
      return failure('INVALID_INPUT', 'Live browser takeover actions cannot be invoked directly by the agent.');
    }
    if (input.action === 'close') {
      await this.closeTaskSession(session.taskKey, input.target);
      return { ok: true, receipt: { action: 'close', risk: 'read', durationMs: 0, verified: true } };
    }
    if (input.action === 'observe') {
      const observation = await driver.observe(session.id, input, signal);
      return { ok: true, receipt: { action: 'observe', risk: 'read', durationMs: 0, verified: true, observation } };
    }
    if (input.action === 'navigate') {
      const blocked = this.validateUrl(input.url, session.taskKey);
      if (blocked) return failure(blocked.code, blocked.reason);
      const crossDomainPolicy = this.crossDomainPolicy(session.observation?.url, input.url);
      if (crossDomainPolicy === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
      if (crossDomainPolicy === 'ask') {
        const current = session.observation;
        const live = driver.getLiveHandle?.(session.id);
        if (!this.options.requestNavigationApproval || input.target || driver.kind !== 'playwright'
          || !current || !live || live.getUrl() !== current.url || live.getActiveTabId?.() !== current.tabId) {
          return failure('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user so the user can confirm switching sites.');
        }
        const fresh = await driver.observe(session.id, { action: 'observe', sessionId: session.id, visual: 'never' }, signal);
        if (fresh.documentId !== current.documentId || fresh.tabId !== current.tabId || fresh.url !== current.url) {
          return failure('STALE_OBSERVATION', 'The browser target changed. Observe the current browser before continuing.', fresh);
        }
        const decision = await this.options.requestNavigationApproval(session.taskKey, current, input.url);
        if (decision === 'waiting') return failure('POLICY_REQUIRES_USER', 'Website access approval is pending. Wait for the user’s decision.');
        if (decision === 'denied') return failure('BLOCKED_URL', 'Website access was not approved.');
        if (signal?.aborted || live.getUrl() !== current.url || live.getActiveTabId?.() !== current.tabId
          || this.humanControlledTasks.has(session.taskKey) || this.options.isHumanControlled?.(session.taskKey)) {
          return failure('STALE_OBSERVATION', 'The browser target changed after approval. Observe the current browser before continuing.');
        }
      }
      const result = await driver.navigate(session.id, input, signal, crossDomainPolicy === 'ask' ? new URL(input.url).origin : undefined);
      return this.validateRedirect(input.url, result, session.taskKey);
    }
    if (input.action === 'tabs') {
      if (input.url) {
        const blocked = this.validateUrl(input.url, session.taskKey);
        if (blocked) return failure(blocked.code, blocked.reason);
        const crossDomainPolicy = this.crossDomainPolicy(session.observation?.url, input.url);
        if (crossDomainPolicy === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
        if (crossDomainPolicy === 'ask') {
          return failure('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user so the user can confirm switching sites.');
        }
      }
      const result = await driver.tabs(session.id, input, signal);
      if (!input.url || !result.ok) return result;
      const finalUrl = result.receipt.tabs?.find((tab) => tab.active)?.url;
      const blocked = finalUrl
        ? this.blockedRedirect(finalUrl, session.taskKey)
        : { code: 'BLOCKED_URL' as const, reason: 'The created tab did not report its final URL.' };
      return blocked ? failure(blocked.code, blocked.reason) : result;
    }
    if (input.action === 'sequence') return this.executeSequence(driver, session, input, signal);
    if (input.action === 'run_script') {
      return failure('INVALID_INPUT', 'Nested run_script calls are not allowed.');
    }

    if (input.action === 'resolve') return driver.perform(session.id, input, signal);
    if ('revision' in input && input.revision !== undefined && session.observation && input.revision !== session.observation.revision) {
      markSecretRefsUnused([secretValuePath]);
      return failure('STALE_OBSERVATION', 'Observation revision is stale; call observe before retrying.', session.observation);
    }
    const target = findActionTarget(input, session.observation);
    const webMcpTool = input.action === 'webmcp_call'
      ? session.observation?.webMcpTools?.find((t) => t.name === input.toolName)
      : undefined;
    let risk = classifyBrowserRisk(input, target, webMcpTool);
    let pointHref: string | undefined;
    if (input.action === 'click_at' && typeof driver.inspectPoint === 'function') {
      const pointInfo = await driver.inspectPoint(session.id, input.x, input.y, undefined, signal).catch(() => undefined);
      risk = classifyGroundedPointRisk(risk, pointInfo);
      pointHref = pointInfo?.href;
    }
    if (input.action === 'upload') {
      const invalidPath = this.invalidUploadPath(session.taskKey, input.paths);
      if (invalidPath) return failure('INVALID_INPUT', invalidPath);
    }
    const currentUrl = driver.getLiveHandle?.(session.id)?.getUrl() || session.observation?.url;
    const secretCheck = this.checkSecretRefValuePolicy(input, secretValuePath, currentUrl);
    if (secretCheck.blocked) {
      return failure('BLOCKED_URL', secretCheck.blocked, session.observation);
    }
    const rawActionPolicy = this.evaluateActionPolicy(input, risk);
    const actionPolicy = rawActionPolicy === 'ask' && risk === 'sensitive' && secretCheck.authorizedSensitiveFill
      ? 'allow'
      : rawActionPolicy;
    const perform = async (execute: (onMutation?: () => void) => Promise<BrowserControlResult>) => {
      const before = session.observation;
      const guard = currentBrowserWriteGuard() ?? (session.writes ??= new BrowserWriteGuard());
      const result = await guard.run(input, before, target, risk, execute,
        () => driver.observe(session.id, { action: 'observe', sessionId: session.id, visual: 'never', target: input.target }, signal));
      return withRisk(this.validateRedirect(before?.url ?? '', result, session.taskKey), risk);
    };
    if (actionPolicy === 'ask') {
      const observation = session.observation;
      if (!input.target && observation && this.options.requestActionApproval && driver.prepareActionApproval
        && (input.action === 'upload' || input.action === 'click' && risk === 'external_effect')) {
        const prepared = await driver.prepareActionApproval(session.id, input, observation, signal);
        if (prepared) {
          const blocked = this.validateUrl(prepared.approval.destination, session.taskKey);
          if (blocked) return failure(blocked.code, blocked.reason);
          const requestApproval = this.options.requestActionApproval;
          return perform(async () => {
            const decision = await requestApproval(session.taskKey, observation, prepared.approval);
            if (decision === 'waiting') return failure('POLICY_REQUIRES_USER', 'Browser action approval is pending. Wait for the user’s decision.');
            if (decision === 'denied') return failure('POLICY_REQUIRES_USER', 'The user did not approve this browser action.');
            if (signal?.aborted || this.humanControlledTasks.has(session.taskKey) || this.options.isHumanControlled?.(session.taskKey)) {
              return failure('STALE_OBSERVATION', 'Browser control changed after approval. Observe the current browser before continuing.');
            }
            return prepared.execute();
          });
        }
      }
      markSecretRefsUnused([secretValuePath]);
      return failure(
        'POLICY_REQUIRES_USER',
        `Browser action requires user review (${risk}). Call request_user so the user can review and complete this step manually.`,
      );
    }
    if (actionPolicy === 'deny') {
      markSecretRefsUnused([secretValuePath]);
      if (input.target?.kind === 'embedded_tab') {
        return failure(
          'POLICY_REQUIRES_USER',
          `Browser action is denied by embedded tab safety policy (${risk}). Call request_user so the user can review and complete this step manually.`,
        );
      }
      return failure('INVALID_INPUT', `Browser action is denied by policy (${risk}).`);
    }
    const linkHref = input.action === 'click' ? target?.href : pointHref;
    if (linkHref) {
      const blocked = this.validateUrl(linkHref, session.taskKey);
      if (blocked) return failure(blocked.code, blocked.reason);
      const crossDomainPolicy = this.crossDomainPolicy(session.observation?.url, linkHref);
      if (crossDomainPolicy === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
      if (crossDomainPolicy === 'ask') {
        return failure('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user so the user can confirm switching sites.');
      }
    }
    return perform(onMutation => onMutation
      ? driver.perform(session.id, input, signal, onMutation)
      : driver.perform(session.id, input, signal));
  }

  /**
   * Locate a natural-language UI target via a dedicated Visual Grounder (UI-TARS / OmniParser / VLM)
   * and dispatch a trusted viewport click while enforcing BrowserRuntime risk, redirect, and HostFacts policies.
   */
  private async groundVisualTargetWithZoom(params: {
    target: string;
    obs: BrowserObservation;
    driver: BrowserDriver;
    sessionId: string;
    zoom?: boolean;
    agentId?: string;
    signal?: AbortSignal;
  }): Promise<VisualGroundingResult> {
    const { target, obs, driver, sessionId, zoom, agentId, signal } = params;
    const viewport = {
      width: obs.viewport?.width ?? obs.visual?.width ?? 1280,
      height: obs.viewport?.height ?? obs.visual?.height ?? 720,
    };
    const grounder = this.options.visualGrounder ?? locateVisualTarget;
    const coarse = await grounder({
      target,
      visual: obs.visual!,
      viewport,
      config: this.options.getAppConfig?.(),
      grounderConfig: this.options.getConfig().visualGrounder,
      agentId,
      signal,
    });
    if (!coarse.found || typeof coarse.x !== 'number' || typeof coarse.y !== 'number') {
      return coarse;
    }
    const shouldZoom = (zoom === true || (typeof coarse.confidence === 'number' && coarse.confidence < 0.72))
      && typeof driver.captureRegion === 'function';
    if (!shouldZoom) return coarse;

    // 2-stage coarse-to-fine crop-and-ground for dense UIs (calendars, tables, icon toolbars).
    const cropW = Math.min(viewport.width, Math.max(320, Math.round(viewport.width * 0.36)));
    const cropH = Math.min(viewport.height, Math.max(220, Math.round(viewport.height * 0.42)));
    const clipX = Math.max(0, Math.min(viewport.width - cropW, Math.round(coarse.x - cropW / 2)));
    const clipY = Math.max(0, Math.min(viewport.height - cropH, Math.round(coarse.y - cropH / 2)));
    const cropped = await driver.captureRegion?.(sessionId, { x: clipX, y: clipY, width: cropW, height: cropH }, signal).catch(() => undefined);
    if (!cropped) return coarse;

    const refined = await grounder({
      target,
      visual: cropped,
      viewport: { width: cropped.width ?? cropW, height: cropped.height ?? cropH },
      config: this.options.getAppConfig?.(),
      grounderConfig: this.options.getConfig().visualGrounder,
      agentId,
      signal,
    }).catch(() => undefined);

    if (refined?.found && typeof refined.x === 'number' && typeof refined.y === 'number') {
      return {
        ...refined,
        x: Math.max(1, Math.min(viewport.width - 1, clipX + refined.x)),
        y: Math.max(1, Math.min(viewport.height - 1, clipY + refined.y)),
      };
    }
    return coarse;
  }

  async executeClickVisual(
    taskKey: string,
    params: {
      target: string;
      zoom?: boolean;
      expect?: import('@xopcai/browser-control-contract').BrowserExpectation;
      sessionId?: string;
      agentId?: string;
    },
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled) return failure('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
    if (this.humanControlledTasks.has(taskKey) || this.options.isHumanControlled?.(taskKey)) {
      return failure('INVALID_INPUT', 'The user currently controls this browser session. Wait for explicit handback before continuing.');
    }
    const targetDesc = params.target.trim();
    if (!targetDesc) return failure('INVALID_INPUT', 'click_visual requires a non-empty visual target description.');

    const risk = classifyVisualTargetRisk(targetDesc);
    const policyDecision = this.evaluateActionPolicy({ action: 'click_at', x: 0, y: 0 }, risk);
    if (policyDecision === 'ask') {
      return failure(
        'POLICY_REQUIRES_USER',
        `Visual click target requires user review (${risk}): "${targetDesc}". Call request_user so the user can review and complete this step manually.`,
      );
    }
    if (policyDecision === 'deny') {
      return failure('INVALID_INPUT', `Visual click target is denied by policy (${risk}): "${targetDesc}".`);
    }

    const obsRes = await this.execute(
      taskKey,
      { action: 'observe', visual: 'always', ...(params.sessionId ? { sessionId: params.sessionId } : {}) },
      signal,
    );
    if (!obsRes.ok) return obsRes;
    const obs = obsRes.receipt.observation;
    if (!obs?.visual) {
      return failure('DRIVER_UNAVAILABLE', 'Visual screenshot is unavailable on this browser; cannot run click_visual.', obs);
    }

    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, obs.sessionId);
      if (!session || session.closing) return failure('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      driver = await this.getDriver();
    } catch (error) {
      return failureFromError(error, signal);
    }

    let grounded: VisualGroundingResult;
    try {
      grounded = await this.groundVisualTargetWithZoom({
        target: targetDesc,
        obs,
        driver,
        sessionId: session.id,
        zoom: params.zoom,
        agentId: params.agentId,
        signal,
      });
    } catch (error) {
      return failureFromError(error, signal);
    }
    if (!grounded.found || typeof grounded.x !== 'number' || typeof grounded.y !== 'number') {
      return failure('TARGET_NOT_FOUND', grounded.reason || `Visual grounder could not locate "${targetDesc}".`, obs);
    }

    // Grounded risk check + Checked Click against the real DOM element at (x, y).
    const pointInfo = await driver.inspectPoint?.(session.id, grounded.x, grounded.y, targetDesc, signal).catch(() => undefined);
    const effectiveRisk = classifyGroundedPointRisk(risk, pointInfo);
    const groundedPolicy = this.evaluateActionPolicy({ action: 'click_at', x: grounded.x, y: grounded.y }, effectiveRisk);
    const actualDesc = pointInfo?.name ? `${pointInfo.role ?? pointInfo.tag ?? 'control'} "${pointInfo.name}"` : targetDesc;
    if (groundedPolicy === 'ask') {
      return failure(
        'POLICY_REQUIRES_USER',
        `Visual click landed on a protected control (${effectiveRisk}): ${actualDesc}. Call request_user so the user can review and complete this step manually.`,
        obs,
      );
    }
    if (groundedPolicy === 'deny') {
      return failure('INVALID_INPUT', `Visual click target is denied by policy (${effectiveRisk}): ${actualDesc}.`, obs);
    }
    if (pointInfo?.href) {
      const blocked = this.validateUrl(pointInfo.href, taskKey);
      if (blocked) return failure(blocked.code, blocked.reason, obs);
      const crossDomain = this.crossDomainPolicy(obs.url, pointInfo.href);
      if (crossDomain === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.', obs);
      if (crossDomain === 'ask') {
        return failure('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user so the user can confirm switching sites.', obs);
      }
    }
    const checkedClick = evaluateCheckedClick({
      targetDescription: targetDesc,
      inspection: pointInfo,
      x: grounded.x,
      y: grounded.y,
      risk: effectiveRisk,
      documentId: obs.documentId,
      lastRefusedSpot: session.lastRefusedVisualClick,
    });
    if (checkedClick.decision === 'refuse_mismatch') {
      session.lastRefusedVisualClick = {
        x: grounded.x,
        y: grounded.y,
        actualLabel: checkedClick.actualLabel,
        documentId: obs.documentId,
        at: Date.now(),
      };
      return failure('EXPECTATION_FAILED', checkedClick.message, obs);
    }
    session.lastRefusedVisualClick = undefined;

    let finalRisk = effectiveRisk;
    if (checkedClick.snapped && (checkedClick.x !== grounded.x || checkedClick.y !== grounded.y)) {
      const snappedInfo = await driver.inspectPoint?.(session.id, checkedClick.x, checkedClick.y, targetDesc, signal).catch(() => undefined);
      finalRisk = classifyGroundedPointRisk(effectiveRisk, snappedInfo);
      const snappedPolicy = this.evaluateActionPolicy({ action: 'click_at', x: checkedClick.x, y: checkedClick.y }, finalRisk);
      if (snappedPolicy === 'ask') {
        const snappedDesc = snappedInfo?.name ? `${snappedInfo.role ?? snappedInfo.tag ?? 'control'} "${snappedInfo.name}"` : targetDesc;
        return failure(
          'POLICY_REQUIRES_USER',
          `Visual click landed on a protected control (${finalRisk}): ${snappedDesc}. Call request_user so the user can review and complete this step manually.`,
          obs,
        );
      }
      if (snappedPolicy === 'deny') {
        return failure('INVALID_INPUT', `Visual click target is denied by policy (${finalRisk}): ${targetDesc}.`, obs);
      }
      if (snappedInfo?.href) {
        const blocked = this.validateUrl(snappedInfo.href, taskKey);
        if (blocked) return failure(blocked.code, blocked.reason, obs);
        const crossDomain = this.crossDomainPolicy(obs.url, snappedInfo.href);
        if (crossDomain === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.', obs);
        if (crossDomain === 'ask') {
          return failure('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user so the user can confirm switching sites.', obs);
        }
      }
    }

    const clickInput: BrowserPrimitiveInput = {
      action: 'click_at',
      sessionId: session.id,
      x: checkedClick.x,
      y: checkedClick.y,
      ...(params.expect ? { expect: params.expect } : {}),
    };
    const guard = currentBrowserWriteGuard() ?? (session.writes ??= new BrowserWriteGuard());
    const raw = await guard.run(clickInput, obs, undefined, finalRisk,
      onMutation => driver.perform(obs.sessionId, clickInput, signal, onMutation),
      () => driver.observe(obs.sessionId, { action: 'observe', sessionId: obs.sessionId, visual: 'never' }, signal),
    ).catch((err) => failureFromError(err, signal));
    const checked = this.constrainResult(withRisk(this.validateRedirect(obs.url, raw, taskKey), finalRisk));
    this.hostFacts.recordAction(taskKey, {
      sessionId: session.id,
      driverKind: driver.kind,
      input: clickInput,
      result: checked,
    });
    if (checked.ok) {
      if (checked.receipt.observation) session.observation = checked.receipt.observation;
      checked.receipt.outputs = {
        ...(checked.receipt.outputs ?? {}),
        visualTarget: targetDesc,
        groundedCoords: `${checkedClick.x},${checkedClick.y}`,
        ...(checkedClick.actualLabel ? { actualTarget: checkedClick.actualLabel } : {}),
        ...(checkedClick.snapped ? { snappedToCenter: 'true' } : {}),
        ...(grounded.modelUsed ? { grounderModel: grounded.modelUsed } : {}),
      };
    } else if (checked.error.observation) {
      session.observation = checked.error.observation;
    }
    return checked;
  }

  async executeHoverVisual(
    taskKey: string,
    params: {
      target: string;
      zoom?: boolean;
      expect?: import('@xopcai/browser-control-contract').BrowserExpectation;
      sessionId?: string;
      agentId?: string;
    },
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled) return failure('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
    const targetDesc = params.target.trim();
    if (!targetDesc) return failure('INVALID_INPUT', 'hover_visual requires a non-empty visual target description.');

    const obsRes = await this.execute(
      taskKey,
      { action: 'observe', visual: 'always', ...(params.sessionId ? { sessionId: params.sessionId } : {}) },
      signal,
    );
    if (!obsRes.ok) return obsRes;
    const obs = obsRes.receipt.observation;
    if (!obs?.visual) {
      return failure('DRIVER_UNAVAILABLE', 'Visual screenshot is unavailable on this browser; cannot run hover_visual.', obs);
    }

    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, obs.sessionId);
      if (!session || session.closing) return failure('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      driver = await this.getDriver();
    } catch (error) {
      return failureFromError(error, signal);
    }

    const grounded = await this.groundVisualTargetWithZoom({
      target: targetDesc,
      obs,
      driver,
      sessionId: session.id,
      zoom: params.zoom,
      agentId: params.agentId,
      signal,
    }).catch((err) => ({ found: false, reason: err instanceof Error ? err.message : String(err) }) as VisualGroundingResult);
    if (!grounded.found || typeof grounded.x !== 'number' || typeof grounded.y !== 'number') {
      return failure('TARGET_NOT_FOUND', grounded.reason || `Visual grounder could not locate "${targetDesc}".`, obs);
    }

    const hoverInput: BrowserPrimitiveInput = {
      action: 'hover_at',
      sessionId: session.id,
      x: grounded.x,
      y: grounded.y,
      ...(params.expect ? { expect: params.expect } : {}),
    };
    const raw = await driver.perform(session.id, hoverInput, signal).catch((err) => failureFromError(err, signal));
    const checked = this.constrainResult(withRisk(raw, 'read'));
    this.hostFacts.recordAction(taskKey, { sessionId: session.id, driverKind: driver.kind, input: hoverInput, result: checked });
    if (checked.ok && checked.receipt.observation) session.observation = checked.receipt.observation;
    return checked;
  }

  async executeDragVisual(
    taskKey: string,
    params: {
      fromTarget: string;
      toTarget?: string;
      deltaX?: number;
      deltaY?: number;
      zoom?: boolean;
      steps?: number;
      expect?: import('@xopcai/browser-control-contract').BrowserExpectation;
      sessionId?: string;
      agentId?: string;
    },
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled) return failure('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
    const fromDesc = params.fromTarget.trim();
    if (!fromDesc) return failure('INVALID_INPUT', 'drag_visual requires a non-empty fromTarget description.');

    const risk = classifyVisualTargetRisk(`${fromDesc} ${params.toTarget ?? ''}`);
    const policyDecision = this.evaluateActionPolicy({ action: 'drag' }, risk);
    if (policyDecision === 'ask') {
      return failure('POLICY_REQUIRES_USER', `Visual drag requires user review (${risk}). Call request_user.`);
    }
    if (policyDecision === 'deny') {
      return failure('INVALID_INPUT', `Visual drag is denied by policy (${risk}).`);
    }

    const obsRes = await this.execute(
      taskKey,
      { action: 'observe', visual: 'always', ...(params.sessionId ? { sessionId: params.sessionId } : {}) },
      signal,
    );
    if (!obsRes.ok) return obsRes;
    const obs = obsRes.receipt.observation;
    if (!obs?.visual) {
      return failure('DRIVER_UNAVAILABLE', 'Visual screenshot is unavailable on this browser; cannot run drag_visual.', obs);
    }

    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, obs.sessionId);
      if (!session || session.closing) return failure('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      driver = await this.getDriver();
    } catch (error) {
      return failureFromError(error, signal);
    }

    const fromGrounded = await this.groundVisualTargetWithZoom({
      target: fromDesc,
      obs,
      driver,
      sessionId: session.id,
      zoom: params.zoom,
      agentId: params.agentId,
      signal,
    }).catch((err) => ({ found: false, reason: err instanceof Error ? err.message : String(err) }) as VisualGroundingResult);
    if (!fromGrounded.found || typeof fromGrounded.x !== 'number' || typeof fromGrounded.y !== 'number') {
      return failure('TARGET_NOT_FOUND', fromGrounded.reason || `Could not locate drag source "${fromDesc}".`, obs);
    }

    let toX: number | undefined;
    let toY: number | undefined;
    if (params.toTarget?.trim()) {
      const toGrounded = await this.groundVisualTargetWithZoom({
        target: params.toTarget.trim(),
        obs,
        driver,
        sessionId: session.id,
        zoom: params.zoom,
        agentId: params.agentId,
        signal,
      }).catch((err) => ({ found: false, reason: err instanceof Error ? err.message : String(err) }) as VisualGroundingResult);
      if (!toGrounded.found || typeof toGrounded.x !== 'number' || typeof toGrounded.y !== 'number') {
        return failure('TARGET_NOT_FOUND', toGrounded.reason || `Could not locate drag destination "${params.toTarget}".`, obs);
      }
      toX = toGrounded.x;
      toY = toGrounded.y;
    }

    const dragInput: BrowserPrimitiveInput = {
      action: 'drag',
      sessionId: session.id,
      fromX: fromGrounded.x,
      fromY: fromGrounded.y,
      ...(typeof toX === 'number' && typeof toY === 'number' ? { toX, toY } : {}),
      ...(typeof params.deltaX === 'number' ? { deltaX: params.deltaX } : {}),
      ...(typeof params.deltaY === 'number' ? { deltaY: params.deltaY } : {}),
      ...(typeof params.steps === 'number' ? { steps: params.steps } : {}),
      ...(params.expect ? { expect: params.expect } : {}),
    };
    const raw = await driver.perform(session.id, dragInput, signal).catch((err) => failureFromError(err, signal));
    const checked = this.constrainResult(withRisk(this.validateRedirect(obs.url, raw, taskKey), risk));
    this.hostFacts.recordAction(taskKey, { sessionId: session.id, driverKind: driver.kind, input: dragInput, result: checked });
    if (checked.ok && checked.receipt.observation) session.observation = checked.receipt.observation;
    return checked;
  }

  async executeVisualRead(
    taskKey: string,
    params: {
      question: string;
      region?: { x: number; y: number; width: number; height: number };
      sessionId?: string;
      agentId?: string;
    },
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled) return failure('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
    const question = params.question.trim();
    if (!question) return failure('INVALID_INPUT', 'visual_read requires a non-empty question.');

    const obsRes = await this.execute(
      taskKey,
      { action: 'observe', visual: params.region ? 'never' : 'always', ...(params.sessionId ? { sessionId: params.sessionId } : {}) },
      signal,
    );
    if (!obsRes.ok) return obsRes;
    const obs = obsRes.receipt.observation;
    if (!obs) return failure('DRIVER_UNAVAILABLE', 'Unable to observe current tab for visual_read.');

    let visual = obs.visual;
    if (params.region) {
      const driver = await this.getDriver();
      if (typeof driver.captureRegion === 'function') {
        visual = await driver.captureRegion(obs.sessionId, params.region, signal).catch(() => undefined);
      }
      if (!visual) {
        const fullObs = await this.execute(taskKey, { action: 'observe', visual: 'always', sessionId: obs.sessionId }, signal);
        if (fullObs.ok) visual = fullObs.receipt.observation?.visual;
      }
    }
    if (!visual) {
      return failure('DRIVER_UNAVAILABLE', 'Visual screenshot is unavailable on this browser; cannot run visual_read.', obs);
    }

    const viewport = {
      width: visual.width ?? obs.viewport?.width ?? 1280,
      height: visual.height ?? obs.viewport?.height ?? 720,
    };
    const reader = this.options.visualReader ?? readVisualContent;
    const startedAt = Date.now();
    let result;
    try {
      result = await reader({
        question,
        visual,
        viewport,
        config: this.options.getAppConfig?.(),
        grounderConfig: this.options.getConfig().visualGrounder,
        agentId: params.agentId,
        signal,
      });
    } catch (error) {
      return failureFromError(error, signal);
    }
    if (!result.ok) {
      return failure('DRIVER_UNAVAILABLE', result.reason || 'Visual reading failed.', obs);
    }
    return {
      ok: true,
      receipt: {
        action: 'observe',
        risk: 'read',
        durationMs: Date.now() - startedAt,
        verified: true,
        observation: { ...obs, visual: undefined },
        outputs: {
          visualReadText: result.text,
          ...(result.modelUsed ? { visualModel: result.modelUsed } : {}),
        },
      },
    };
  }

  async executeMapTabs(
    taskKey: string,
    params: {
      urls: string[];
      concurrency?: number;
      selector?: string;
      fields?: Record<string, string>;
      limit?: number;
      maxChars?: number;
      query?: string;
      sessionId?: string;
    },
    signal?: AbortSignal,
  ): Promise<{
    ok: true;
    results: Array<{
      url: string;
      ok: boolean;
      finalUrl?: string;
      title?: string;
      text?: string;
      items?: Array<Record<string, string>>;
      totalMatched?: number;
      error?: string;
    }>;
  } | { ok: false; error: import('@xopcai/browser-control-contract').BrowserControlError }> {
    const failMap = (
      code: import('@xopcai/browser-control-contract').BrowserControlError['code'],
      message: string,
    ): { ok: false; error: import('@xopcai/browser-control-contract').BrowserControlError } => ({
      ok: false,
      error: { code, message },
    });

    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled) return failMap('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    if (signal?.aborted) return failMap('ABORTED', 'Operation was aborted.');
    const rawUrls = Array.isArray(params.urls) ? params.urls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0) : [];
    if (rawUrls.length === 0 || rawUrls.length > 6) {
      return failMap('INVALID_INPUT', 'browser.mapTabs requires 1 to 6 URLs.');
    }

    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, params.sessionId);
      if (!session || session.closing) return failMap('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      driver = await this.getDriver();
    } catch (error) {
      const errRes = failureFromError(error, signal);
      return errRes.ok ? failMap('DRIVER_UNAVAILABLE', 'Browser driver unavailable.') : errRes;
    }

    const baseUrl = session.observation?.url;
    const resolvedUrls: string[] = [];
    for (const raw of rawUrls) {
      let href = raw.trim();
      if (baseUrl && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) {
        try { href = new URL(href, baseUrl).href; } catch { /* validated below */ }
      }
      const blocked = this.validateUrl(href, taskKey);
      if (blocked) {
        const err = failMap(blocked.code, blocked.reason);
        this.hostFacts.recordAction(taskKey, {
          sessionId: session.id,
          driverKind: driver.kind,
          input: { action: 'navigate', url: href },
          result: err,
        });
        return err;
      }
      const cross = this.crossDomainPolicy(baseUrl, href);
      if (cross === 'deny') return failMap('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
      if (cross === 'ask') {
        return failMap('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user.');
      }
      resolvedUrls.push(href);
    }

    if (typeof driver.mapUrls === 'function') {
      const mapped = await driver.mapUrls(session.id, {
        urls: resolvedUrls,
        concurrency: params.concurrency,
        selector: params.selector,
        fields: params.fields,
        limit: params.limit,
        maxChars: params.maxChars,
        query: params.query,
      }, signal);
      for (const item of mapped) {
        if (item.blockedCode) {
          const blockedErr = failMap(item.blockedCode, item.error || 'Blocked redirect in parallel tab.');
          this.hostFacts.recordAction(taskKey, {
            sessionId: session.id,
            driverKind: driver.kind,
            input: { action: 'navigate', url: item.url },
            result: blockedErr,
          });
          return blockedErr;
        }
        if (item.ok && item.finalUrl) {
          const redirectBlocked = this.blockedRedirect(item.finalUrl, taskKey);
          if (redirectBlocked) {
            const blockedErr = failMap(redirectBlocked.code, redirectBlocked.reason);
            this.hostFacts.recordAction(taskKey, {
              sessionId: session.id,
              driverKind: driver.kind,
              input: { action: 'navigate', url: item.url },
              result: blockedErr,
            });
            return blockedErr;
          }
          this.hostFacts.recordAction(taskKey, {
            sessionId: session.id,
            driverKind: driver.kind,
            input: { action: 'navigate', url: item.url },
            result: {
              ok: true,
              receipt: {
                action: 'navigate',
                risk: 'read',
                durationMs: 0,
                verified: true,
                observation: {
                  sessionId: session.id,
                  tabId: 'parallel-worker',
                  revision: session.observation?.revision ?? 0,
                  documentId: 'parallel-worker',
                  url: item.finalUrl,
                  title: item.title ?? '',
                  nodes: [],
                  changes: { added: [], changed: [], removed: [] },
                },
              },
            },
          });
        }
      }
      return { ok: true, results: mapped };
    }

    // Sequential fallback for drivers without native parallel worker tabs.
    const results: Array<{
      url: string;
      ok: boolean;
      finalUrl?: string;
      title?: string;
      text?: string;
      items?: Array<Record<string, string>>;
      totalMatched?: number;
      error?: string;
    }> = [];
    for (const url of resolvedUrls) {
      const nav = await this.execute(taskKey, { action: 'navigate', url, sessionId: session.id }, signal);
      if (!nav.ok) {
        if (nav.error.code === 'BLOCKED_URL' || nav.error.code === 'POLICY_REQUIRES_USER') return nav;
        results.push({ url, ok: false, error: nav.error.message });
        continue;
      }
      const obs = nav.receipt.observation;
      if (params.selector) {
        const q = await this.execute(taskKey, {
          action: 'query_dom',
          selector: params.selector,
          ...(params.fields ? { fields: params.fields } : {}),
          ...(params.limit ? { limit: params.limit } : {}),
          sessionId: session.id,
        }, signal);
        if (q.ok && q.receipt.domQuery) {
          results.push({
            url,
            ok: true,
            finalUrl: q.receipt.domQuery.url,
            title: q.receipt.domQuery.title,
            items: q.receipt.domQuery.items,
            totalMatched: q.receipt.domQuery.totalMatched,
          });
        } else {
          results.push({ url, ok: false, finalUrl: obs?.url, title: obs?.title, error: q.ok ? 'No domQuery' : q.error.message });
        }
      } else {
        const ex = await this.execute(taskKey, {
          action: 'extract',
          maxChars: params.maxChars ?? 2_500,
          ...(params.query ? { query: params.query } : {}),
          sessionId: session.id,
        }, signal);
        if (ex.ok && ex.receipt.extracted) {
          results.push({
            url,
            ok: true,
            finalUrl: ex.receipt.extracted.url,
            title: ex.receipt.extracted.title,
            text: ex.receipt.extracted.text,
          });
        } else {
          results.push({ url, ok: false, finalUrl: obs?.url, title: obs?.title, error: ex.ok ? 'No extract' : ex.error.message });
        }
      }
    }
    return { ok: true, results };
  }

  /**
   * Agent-blind credential autofill at the browser driver boundary (Muse-style Vault injection).
   * Enforces exact-origin matching and per-entry Vault policy (`manual_only` / `ask` / `auto`)
   * without ever returning plaintext credentials to the LLM, tool receipts, or logs.
   */
  async executeFillCredential(
    taskKey: string,
    params: {
      credentialId: string;
      vault: BrowserVaultService;
      sessionId?: string;
    },
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled) return failure('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
    if (this.humanControlledTasks.has(taskKey) || this.options.isHumanControlled?.(taskKey)) {
      return failure('INVALID_INPUT', 'The user currently controls this browser session. Wait for explicit handback before continuing.');
    }
    const credentialId = params.credentialId.trim();
    if (!credentialId) {
      return failure('INVALID_INPUT', 'fill_credential requires a non-empty credentialId.');
    }
    const session = this.sessionsByTask.get(taskKey);
    if (!session || session.closing || (params.sessionId && params.sessionId !== session.id)) {
      return failure('SESSION_NOT_FOUND', 'Open the login page in a browser session before calling fill_credential.');
    }
    let driver: BrowserDriver;
    try {
      driver = await this.getDriver();
    } catch (error) {
      return failureFromError(error, signal);
    }
    session.lastUsedAt = Date.now();
    const liveHandle = driver.getLiveHandle?.(session.id);
    const fillCredentials = liveHandle?.fillCredentials;
    if (!liveHandle || typeof fillCredentials !== 'function') {
      return failure(
        'POLICY_REQUIRES_USER',
        'Direct vault autofill is not supported on this browser driver. Call request_user so the user can sign in manually.',
        session.observation,
      );
    }
    const meta = params.vault.getMeta(credentialId);
    if (!meta) {
      return failure('INVALID_INPUT', `Vault credential "${credentialId}" was not found.`, session.observation);
    }
    const liveUrl = liveHandle.getUrl() || session.observation?.url || '';
    const liveOrigin = parseHttpOrigin(liveUrl);
    if (!liveOrigin || liveOrigin !== meta.origin) {
      return failure(
        'BLOCKED_URL',
        `Vault credential "${meta.label}" belongs to ${meta.origin}, not ${liveOrigin ?? 'the current page'}. Refusing cross-origin autofill.`,
        session.observation,
      );
    }
    if (meta.policy === 'manual_only') {
      return failure(
        'POLICY_REQUIRES_USER',
        `Vault credential "${meta.label}" (${meta.usernameHint}) is restricted to manual takeover only. Call request_user with category="login" so the user can fill it from the Vault toolbar.`,
        session.observation,
      );
    }

    const actionPromise = (async (): Promise<BrowserControlResult> => {
      const startedAt = Date.now();
      const freshBefore = await driver.observe(session.id, { action: 'observe', sessionId: session.id, visual: 'never' }, signal).catch(() => session.observation);
      if (!freshBefore) {
        return failure('STALE_OBSERVATION', 'Observe the current login page before filling saved credentials.');
      }
      if (parseHttpOrigin(freshBefore.url) !== meta.origin) {
        return failure(
          'BLOCKED_URL',
          `Page origin changed to ${freshBefore.url}; refusing cross-origin autofill for ${meta.origin}.`,
          freshBefore,
        );
      }

      if (meta.policy === 'ask') {
        if (!this.options.requestActionApproval) {
          return failure(
            'POLICY_REQUIRES_USER',
            `Filling saved login "${meta.label}" (${meta.usernameHint}) requires user approval. Call request_user with category="login" so the user can fill it directly.`,
            freshBefore,
          );
        }
        const decision = await this.options.requestActionApproval(taskKey, freshBefore, {
          operation: 'Fill saved login',
          destination: meta.origin,
          fingerprint: `${meta.id}:${meta.updatedAt}`,
          summary: `Fill saved Vault login "${meta.label}" (${meta.usernameHint}) on ${meta.origin}. Passwords stay hidden from the Agent.`,
        });
        if (decision === 'waiting') {
          return failure('POLICY_REQUIRES_USER', 'Vault login approval is pending. Wait for the user’s decision.');
        }
        if (decision === 'denied') {
          return failure(
            'POLICY_REQUIRES_USER',
            `The user declined autofilling "${meta.label}". Call request_user with category="login" if manual sign-in is still needed.`,
            freshBefore,
          );
        }
      }

      const current = params.vault.getMeta(meta.id);
      if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
      if (
        !current || current.updatedAt !== meta.updatedAt || current.policy !== meta.policy
        || this.sessionsByTask.get(taskKey) !== session || session.closing
        || this.humanControlledTasks.has(taskKey) || this.options.isHumanControlled?.(taskKey)
        || parseHttpOrigin(liveHandle.getUrl()) !== meta.origin
      ) {
        return failure('STALE_OBSERVATION', 'Login, page or control changed. Review the current page before retrying.');
      }

      let resolved: ReturnType<BrowserVaultService['resolveSecretForOrigin']>;
      try {
        resolved = params.vault.resolveSecretForOrigin(meta.id, liveHandle.getUrl());
      } catch (error) {
        if (error instanceof BrowserVaultError) {
          return failure(error.code === 'VAULT_ORIGIN_MISMATCH' ? 'BLOCKED_URL' : 'INVALID_INPUT', error.message, freshBefore);
        }
        return failureFromError(error, signal);
      }

      let fillOutcome: { filledUsername: boolean; filledPassword: boolean };
      try {
        fillOutcome = await fillCredentials(meta.origin, resolved.secret);
      } catch {
        return failure('TARGET_NOT_FOUND', 'Could not fill this page. Check the login form before retrying.');
      }

      liveHandle.invalidateRefs();
      const afterObs = await driver.observe(session.id, { action: 'observe', sessionId: session.id, visual: 'never' }, signal)
        .catch(() => freshBefore);
      if (afterObs) {
        session.observation = afterObs;
        this.options.publishManagedLive?.(taskKey, {
          browserSessionId: session.id,
          driver: this.getActivityDriver(),
          handle: liveHandle,
          url: afterObs.url,
          title: afterObs.title,
          actionLabel: 'Filling saved login',
        });
      }

      this.options.emit?.('browser.vault.filled', {
        conversationId: taskKey,
        sessionId: session.id,
        credentialId: meta.id,
        origin: meta.origin,
        policy: meta.policy,
        filledUsername: fillOutcome.filledUsername,
        filledPassword: fillOutcome.filledPassword,
      });

      if (!fillOutcome.filledUsername && !fillOutcome.filledPassword) {
        return failure(
          'TARGET_NOT_FOUND',
          `No visible username or password input fields were found on ${meta.origin}. Switch to the password login tab first, or call request_user if QR/manual sign-in is required.`,
          afterObs,
        );
      }

      const result: BrowserControlResult = {
        ok: true,
        receipt: {
          action: 'fill',
          risk: 'sensitive',
          durationMs: Date.now() - startedAt,
          verified: true,
          observation: afterObs,
          outputs: {
            vaultCredentialId: meta.id,
            vaultLabel: meta.label,
            vaultAccountHint: meta.usernameHint,
            filledUsername: String(fillOutcome.filledUsername),
            filledPassword: String(fillOutcome.filledPassword),
          },
        },
      };
      this.hostFacts.recordAction(taskKey, {
        sessionId: session.id,
        driverKind: driver.kind,
        input: { action: 'observe', sessionId: session.id },
        result,
      });
      return this.constrainResult(result);
    })();
    this.activeActions.set(taskKey, actionPromise);
    try {
      return await actionPromise;
    } finally {
      if (this.activeActions.get(taskKey) === actionPromise) this.activeActions.delete(taskKey);
    }
  }

  private async executeSequence(
    driver: BrowserDriver,
    session: RuntimeSession,
    input: BrowserSequenceInput,
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    const config = this.options.getConfig();
    if (input.steps.length === 0 || input.steps.length > config.limits.maxSequenceLength) {
      markSecretRefsUnused('all');
      return failure('INVALID_INPUT', `Sequence length must be between 1 and ${config.limits.maxSequenceLength}.`);
    }
    const startedAt = Date.now();
    const initial = session.observation;
    if (!initial || input.revision !== initial.revision) {
      markSecretRefsUnused('all');
      return failure('STALE_OBSERVATION', 'Sequence requires the latest browser observation.', initial);
    }
    let revision = input.revision;
    let last: BrowserControlResult | undefined;
    let highestRisk: BrowserRiskLevel = 'draft';
    let highestPolicyRisk: BrowserRiskLevel = 'draft';
    const currentUrl = driver.getLiveHandle?.(session.id)?.getUrl() || initial.url;
    for (const [index, step] of input.steps.entries()) {
      const target = findActionTarget(step as BrowserActionInput, session.observation);
      const risk = classifyBrowserRisk(step as BrowserActionInput, target);
      if (riskRank(risk) > riskRank(highestRisk)) highestRisk = risk;
      const secretCheck = this.checkSecretRefValuePolicy(step as BrowserActionInput, `steps[${index}].value`, currentUrl);
      if (secretCheck.blocked) {
        return failure('BLOCKED_URL', secretCheck.blocked, initial);
      }
      const stepPolicyRisk: BrowserRiskLevel =
        risk === 'sensitive'
        && secretCheck.authorizedSensitiveFill
        && this.evaluateActionPolicy(step as BrowserActionInput, risk) === 'ask'
          ? 'draft'
          : risk;
      if (riskRank(stepPolicyRisk) > riskRank(highestPolicyRisk)) highestPolicyRisk = stepPolicyRisk;
    }
    const sequencePolicy = this.evaluateActionPolicy(input, highestPolicyRisk);
    if (sequencePolicy === 'ask') {
      markSecretRefsUnused('all');
      return failure(
        'POLICY_REQUIRES_USER',
        `Browser action requires user review (${highestPolicyRisk}). Call request_user so the user can review and complete this step manually.`,
      );
    }
    if (sequencePolicy === 'deny') {
      markSecretRefsUnused('all');
      if (input.target?.kind === 'embedded_tab') {
        return failure(
          'POLICY_REQUIRES_USER',
          `Browser action is denied by embedded tab safety policy (${highestPolicyRisk}). Call request_user so the user can review and complete this step manually.`,
        );
      }
      return failure('INVALID_INPUT', `Browser action is denied by policy (${highestPolicyRisk}).`);
    }

    const markRemainingStepsUnused = (fromIndex: number) => {
      const remaining: string[] = [];
      for (let i = fromIndex; i < input.steps.length; i += 1) {
        remaining.push(`steps[${i}].value`);
      }
      if (remaining.length > 0) markSecretRefsUnused(remaining);
    };

    for (const [index, step] of input.steps.entries()) {
      const expect = step.expect ?? (index === input.steps.length - 1 ? input.expect : undefined);
      const primitive: BrowserPrimitiveInput = {
        ...step,
        sessionId: session.id,
        ...(input.target !== undefined ? { target: input.target } : {}),
        revision,
        ...(expect !== undefined ? { expect } : {}),
      };
      if (signal?.aborted) {
        markRemainingStepsUnused(index);
        return failure('ABORTED', 'Operation was aborted.');
      }
      if (session.closing || this.humanControlledTasks.has(session.taskKey) || this.options.isHumanControlled?.(session.taskKey)
        || (session.boundTarget && !isDeepStrictEqual(session.boundTarget, this.options.resolveTarget?.(session.taskKey)))) {
        markRemainingStepsUnused(index);
        return failure('STALE_OBSERVATION', 'Sequence stopped because control changed. Observe after handback before continuing.');
      }
      try {
        last = await this.dispatch(driver, session, primitive, signal, `steps[${index}].value`);
      } catch (error) {
        markRemainingStepsUnused(index + 1);
        throw error;
      }
      if (!last.ok) {
        markRemainingStepsUnused(index + 1);
        return last;
      }
      if (riskRank(last.receipt.risk) > riskRank(highestRisk)) highestRisk = last.receipt.risk;
      const observation = last.receipt.observation;
      if (!observation) {
        markRemainingStepsUnused(index + 1);
        return failure('EXPECTATION_FAILED', 'Sequence step did not return an observation. Check the page before continuing.');
      }
      const mismatch = verifyBrowserExpectation(expect, observation);
      if (mismatch) {
        markRemainingStepsUnused(index + 1);
        return failure('EXPECTATION_FAILED', mismatch, observation);
      }
      if (index < input.steps.length - 1 && (observation.documentId !== initial.documentId
        || observation.tabId !== initial.tabId || observation.revision <= revision)) {
        markRemainingStepsUnused(index + 1);
        return failure('STALE_OBSERVATION', 'Sequence stopped because the document, tab or observation changed unexpectedly.', observation);
      }
      session.observation = observation;
      revision = observation.revision;
    }
    if (!last?.ok) return failure('INVALID_INPUT', 'Sequence did not execute.');
    if (input.expect) {
      const observation = last.receipt.observation;
      const mismatch = observation ? verifyBrowserExpectation(input.expect, observation) : 'Sequence did not produce a final observation.';
      if (mismatch) return failure('EXPECTATION_FAILED', mismatch, observation);
    }
    return {
      ok: true,
      receipt: { ...last.receipt, action: 'sequence', risk: highestRisk, durationMs: Date.now() - startedAt },
    };
  }

  private checkSecretRefValuePolicy(
    input: BrowserActionInput,
    valuePath: string,
    currentUrl: string | undefined,
  ): { blocked?: string; authorizedSensitiveFill: boolean } {
    if (input.action !== 'fill' && input.action !== 'select') {
      return { authorizedSensitiveFill: false };
    }
    const injection = getSecretRefInjection(valuePath);
    if (!injection) {
      return { authorizedSensitiveFill: false };
    }
    if (injection.origin) {
      const pageOrigin = parseHttpOrigin(currentUrl);
      if (!pageOrigin || pageOrigin !== injection.origin) {
        return {
          blocked: `Secret handle is bound to ${injection.origin}, not ${pageOrigin ?? 'the current page'}. Refusing cross-origin browser injection.`,
          authorizedSensitiveFill: false,
        };
      }
    }
    return {
      authorizedSensitiveFill: input.action === 'fill' && input.submit !== true,
    };
  }

  private evaluateActionPolicy(input: BrowserActionInput, risk: BrowserRiskLevel): 'allow' | 'ask' | 'deny' {
    if (!['external_effect', 'destructive', 'sensitive'].includes(risk)) return 'allow';
    const security = this.options.getConfig().security;
    return input.action === 'upload' ? security.uploads : security.consequentialActions;
  }

  private validateUrl(
    url: string,
    taskKey: string,
  ): { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string } | null {
    if (containsApiKeyPattern(url)) {
      return { code: 'BLOCKED_URL', reason: 'URL contains a credential-like value.' };
    }
    try {
      const security = this.options.getConfig().security;
      const host = new URL(url).hostname.toLowerCase();
      const trustedSetup = this.options.isTrustedSetupUrl?.(taskKey, url) === true;
      const allowed = security.allowedPrivateHosts
        .some((candidate) => candidate.toLowerCase() === host)
        || trustedSetup;
      assertBrowserUrlAllowed(url, { privateHostAllowed: allowed });
      if (!trustedSetup) {
        const domainDecision = evaluateDomainPolicy(url, security.domainPolicy);
        if (domainDecision.decision === 'deny') {
          return { code: domainDecision.code, reason: domainDecision.reason };
        }
      }
      return null;
    } catch (error) {
      return { code: 'BLOCKED_URL', reason: error instanceof Error ? error.message : String(error) };
    }
  }

  private validateRedirect(requestedUrl: string, result: BrowserControlResult, taskKey: string): BrowserControlResult {
    if (!result.ok || !result.receipt.observation) return result;
    const finalUrl = result.receipt.observation.url;
    if (finalUrl === requestedUrl) return result;
    const blocked = this.blockedRedirect(finalUrl, taskKey);
    return blocked ? failure(blocked.code, blocked.reason, result.receipt.observation) : result;
  }

  private blockedRedirect(
    finalUrl: string,
    taskKey: string,
  ): { code: 'BLOCKED_URL' | 'POLICY_REQUIRES_USER'; reason: string } | undefined {
    try {
      const security = this.options.getConfig().security;
      const host = new URL(finalUrl).hostname.toLowerCase();
      const trustedSetup = this.options.isTrustedSetupUrl?.(taskKey, finalUrl) === true;
      const allowed = security.allowedPrivateHosts
        .some((candidate) => candidate.toLowerCase() === host)
        || trustedSetup;
      const ssrfBlocked = checkPostRedirectUrl(finalUrl, { privateHostAllowed: allowed });
      if (ssrfBlocked) return { code: 'BLOCKED_URL', reason: ssrfBlocked };
      if (!trustedSetup) {
        const domainDecision = evaluateDomainPolicy(finalUrl, security.domainPolicy);
        if (domainDecision.decision === 'deny') {
          return { code: domainDecision.code, reason: domainDecision.reason };
        }
      }
      return undefined;
    } catch {
      return { code: 'BLOCKED_URL', reason: 'Browser returned an invalid final URL.' };
    }
  }

  private crossDomainPolicy(currentUrl: string | undefined, nextUrl: string): 'allow' | 'ask' | 'deny' {
    if (!currentUrl || currentUrl === 'about:blank') return 'allow';
    try {
      if (new URL(currentUrl).hostname === new URL(nextUrl).hostname) return 'allow';
    } catch {
      return 'allow';
    }
    return this.options.getConfig().security.crossDomainNavigation;
  }

  private invalidUploadPath(taskKey: string, paths: string[]): string | null {
    for (const path of paths) {
      const sensitive = isSensitiveUploadPath(path);
      if (sensitive) return sensitive;
    }

    const staging = this.options.uploadStaging;
    if (staging && this.options.requireStagedUploads) {
      const invalid = paths.find((path) => !staging.isPathInTaskUploads(taskKey, path));
      return invalid ? `Upload path must be inside the browser staging uploads directory: ${invalid}` : null;
    }

    const roots = this.options.allowedUploadRoots ?? [];
    if (roots.length === 0 && !staging) {
      return 'File uploads are unavailable because no upload root is configured.';
    }
    const invalid = paths.find((path) => {
      if (staging?.isPathInTaskUploads(taskKey, path)) return false;
      return !isPathWithinAllowedRoots(path, roots);
    });
    return invalid ? `Upload path is outside the allowed workspace: ${invalid}` : null;
  }

  private async resolveSession(taskKey: string, requestedId?: string): Promise<RuntimeSession | null> {
    const existing = this.sessionsByTask.get(taskKey);
    if (existing) return !requestedId || requestedId === existing.id ? existing : null;
    if (requestedId) {
      if (this.opening.has(taskKey)) return null;
      if (!this.options.canRestoreSetupSession?.(taskKey, requestedId)) return null;
      const restored = { id: requestedId, taskKey, lastUsedAt: Date.now() };
      this.sessionsByTask.set(taskKey, restored);
      return restored;
    }
    const pending = this.opening.get(taskKey);
    if (pending) return pending;
    const opening = this.openSession(taskKey);
    this.opening.set(taskKey, opening);
    try {
      return await opening;
    } finally {
      this.opening.delete(taskKey);
    }
  }

  private async openSession(taskKey: string): Promise<RuntimeSession> {
    const session = { id: randomUUID(), taskKey, lastUsedAt: Date.now() };
    const driver = await this.getDriver();
    this.pendingSessionTaskKeys.set(session.id, taskKey);
    try {
      const viewportPreset = this.options.resolvePreferredViewport?.(taskKey);
      await driver.createSession(session.id, viewportPreset ? { viewportPreset } : undefined);
    } finally {
      this.pendingSessionTaskKeys.delete(session.id);
    }
    this.sessionsByTask.set(taskKey, session);
    this.options.emit?.('browser.session.started', { sessionId: session.id, taskKey, driver: driver.kind });
    return session;
  }

  /** Disconnect a cached driver whose configuration no longer matches when no sessions are active. */
  async reloadDriverIfIdle(): Promise<boolean> {
    if (!this.driver || this.connecting) return false;
    if (this.sessionsByTask.size > 0 || this.opening.size > 0) return false;
    const nextKey = this.currentDriverKey();
    if (nextKey === this.driverKey) return false;
    const stale = this.driver;
    this.driver = null;
    this.driverKey = null;
    await stale.disconnect().catch(() => {});
    return true;
  }

  private currentDriverKey(): string {
    return this.options.getDriverKey?.() ?? JSON.stringify(this.options.getConfig().driver);
  }

  private async getDriver(): Promise<BrowserDriver> {
    const nextKey = this.currentDriverKey();
    if (this.driver) {
      if (nextKey === this.driverKey || this.sessionsByTask.size > 0 || this.opening.size > 0) {
        return this.driver;
      }
      const stale = this.driver;
      this.driver = null;
      this.driverKey = null;
      await stale.disconnect().catch(() => {});
    }
    if (this.connecting) return this.connecting;
    this.connecting = this.options.createDriver().then(async (driver) => {
      await driver.connect();
      this.driver = driver;
      this.driverKey = nextKey;
      return driver;
    });
    try {
      return await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  private constrainResult(result: BrowserControlResult): BrowserControlResult {
    const observation = 'error' in result ? result.error.observation : result.receipt.observation;
    if (!observation) return result;
    const { maxNodes, maxCharacters } = this.options.getConfig().observation;
    const nodes = [] as BrowserObservation['nodes'];
    let characters = 0;
    for (const node of observation.nodes.slice(0, maxNodes)) {
      const size = node.name.length + (node.value?.length ?? 0) + (node.description?.length ?? 0);
      if (characters + size > maxCharacters) break;
      characters += size;
      nodes.push(node);
    }
    if (nodes.length === observation.nodes.length) return result;
    const refs = new Set(nodes.map((node) => node.ref));
    const constrained = {
      ...observation,
      nodes,
      changes: {
        added: observation.changes.added.filter((node) => refs.has(node.ref)),
        changed: observation.changes.changed.filter((node) => refs.has(node.ref)),
        removed: observation.changes.removed,
      },
    };
    return 'error' in result
      ? { ok: false, error: { ...result.error, observation: constrained } }
      : { ok: true, receipt: { ...result.receipt, observation: constrained } };
  }

  private evictExpiredSessions(): void {
    if (this.options.retainSessionsUntilStopped) return;
    const expiresBefore = Date.now() - this.options.getConfig().limits.sessionTimeoutMs;
    for (const [taskKey, session] of this.sessionsByTask) {
      if (session.closing || session.lastUsedAt >= expiresBefore) continue;
      if (this.pinnedTasks.has(taskKey) || this.options.isSessionPinned?.(taskKey)) continue;
      this.options.publishManagedLive?.(taskKey, undefined);
      this.options.uploadStaging?.clearTaskUploads(taskKey);
      this.scriptRepl.clearTaskState(taskKey);
      void this.driver?.closeSession(session.id).catch(() => {});
      this.sessionsByTask.delete(taskKey);
    }
  }
}

function failure(
  code: Extract<BrowserControlResult, { ok: false }>['error']['code'],
  message: string,
  observation?: BrowserObservation,
): BrowserControlResult {
  return { ok: false, error: { code, message, observation } };
}

function failureFromError(error: unknown, signal?: AbortSignal): BrowserControlResult {
  const message = error instanceof Error ? error.message : String(error);
  const errorCode = error && typeof error === 'object' && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : '';
  const code: Extract<BrowserControlResult, { ok: false }>['error']['code'] =
    signal?.aborted || errorCode === 'TOOL_CANCELLED' || /\baborted\b/i.test(message)
      ? 'ABORTED'
      : errorCode === 'TOOL_TIMEOUT' || /timeout|timed out/i.test(message)
        ? 'TIMEOUT'
        : 'DRIVER_UNAVAILABLE';
  return failure(code, message);
}

function withRisk(result: BrowserControlResult, risk: BrowserRiskLevel): BrowserControlResult {
  return result.ok ? { ok: true, receipt: { ...result.receipt, risk } } : result;
}

function riskRank(risk: BrowserRiskLevel): number {
  return ['read', 'draft', 'external_effect', 'destructive', 'sensitive'].indexOf(risk);
}

function findActionTarget(
  input: BrowserActionInput,
  observation: BrowserObservation | undefined,
): BrowserObservation['nodes'][number] | undefined {
  const ref = 'ref' in input && input.ref
    ? input.ref
    : input.action === 'press'
      ? observation?.focused
      : undefined;
  return ref ? observation?.nodes.find((node) => node.ref === ref || (/^e\d+$/.test(ref) && node.ref === 'xopc-' + ref)) : undefined;
}

function parseHttpOrigin(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.origin;
  } catch {
    // Ignore non-HTTP URLs such as about:blank.
  }
  return undefined;
}

function withoutVisual<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value, (key, child) => key === 'visual' ? undefined : child)) as T;
}

function formatLiveActionLabel(input: BrowserActionInput): string {
  switch (input.action) {
    case 'navigate': {
      try {
        const u = new URL(input.url);
        return `Opening ${u.hostname}`;
      } catch {
        return 'Opening page';
      }
    }
    case 'observe':
      return 'Inspecting page';
    case 'extract':
      return input.query ? `Searching "${input.query.slice(0, 24)}"` : 'Reading page';
    case 'query_dom':
      return 'Reading page data';
    case 'network':
      return 'Inspecting network';
    case 'webmcp_call':
      return `Running ${input.toolName.slice(0, 24)}`;
    case 'run_script':
      return 'Working on page';
    case 'click':
    case 'click_at':
      return 'Clicking element';
    case 'hover':
      return 'Hovering element';
    case 'fill':
      return 'Filling field';
    case 'select':
      return 'Choosing option';
    case 'check':
      return input.checked === false ? 'Unchecking option' : 'Checking option';
    case 'press':
      return `Pressing ${input.key}`;
    case 'scroll':
      return input.deltaY < 0 ? 'Scrolling up' : 'Scrolling down';
    case 'wait':
      return 'Waiting for page';
    case 'history':
      return input.direction === 'back' ? 'Going back' : input.direction === 'forward' ? 'Going forward' : 'Reloading page';
    case 'upload':
      return 'Uploading file';
    case 'tabs':
      return input.operation === 'create' ? 'Opening new tab' : input.operation === 'activate' ? 'Switching tab' : 'Managing tabs';
    default:
      return 'Working on page';
  }
}
