import { randomUUID } from 'node:crypto';

import type {
  BrowserActionInput,
  BrowserControlResult,
  BrowserObservation,
  BrowserRiskLevel,
  BrowserSequenceInput,
  BrowserTarget,
} from '@xopcai/browser-control-contract';

import type { Config } from '../../config/schema.js';
import { BrowserHostFactsLedger, type BrowserHostFacts } from '../host-facts.js';
import { checkPostRedirectUrl, assertBrowserUrlAllowed, containsApiKeyPattern, evaluateDomainPolicy } from '../url-policy.js';
import { BrowserUploadStaging, isPathWithinAllowedRoots, isSensitiveUploadPath } from '../upload-staging.js';
import type { BrowserDriver, BrowserPrimitiveInput, ManagedBrowserLiveHandle } from '../drivers/browser-driver.js';
import { classifyBrowserRisk, classifyVisualTargetRisk } from '../policy/browser-policy.js';
import { BrowserScriptRepl } from '../repl/browser-script-repl.js';
import { verifyBrowserExpectation } from '../verification/expectation.js';
import { locateVisualTarget, type VisualGrounderFn } from '../vision/visual-grounder.js';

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
  publishPreview?: (taskKey: string, source?: { endpointId: string; browserSessionId: string; tabId: number; origin: string }) => void;
  publishManagedLive?: (taskKey: string, source?: { browserSessionId: string; handle: ManagedBrowserLiveHandle; url: string; title: string }) => void;
  isSessionPinned?: (taskKey: string) => boolean;
  isHumanControlled?: (taskKey: string) => boolean;
  resolveTarget?: (taskKey: string) => BrowserTarget | undefined;
  retainSessionsUntilStopped?: boolean;
  /** Optional custom visual grounder override for `click_visual` (defaults to `locateVisualTarget`). */
  visualGrounder?: VisualGrounderFn;
  /** Optional full app config resolver for visual grounder model routing. */
  getAppConfig?: () => Config | undefined;
}

interface RuntimeSession {
  id: string;
  taskKey: string;
  observation?: BrowserObservation;
  lastUsedAt: number;
  closing?: Promise<void>;
}

export class BrowserRuntime {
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

  getLiveHandle(taskKey: string): ManagedBrowserLiveHandle | undefined {
    const session = this.sessionsByTask.get(taskKey);
    if (!session || session.closing) return undefined;
    return this.driver?.getLiveHandle?.(session.id);
  }

  async waitForIdle(taskKey: string, timeoutMs = 5_000): Promise<void> {
    const active = this.activeActions.get(taskKey);
    if (!active) return;
    await Promise.race([
      active.catch(() => {}),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  async execute(taskKey: string, input: BrowserActionInput, signal?: AbortSignal): Promise<BrowserControlResult> {
    this.evictExpiredSessions();
    if (!this.options.getConfig().enabled && input.action !== 'close') return failure('DRIVER_UNAVAILABLE', 'Browser Control is disabled.');
    if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
    if (input.action !== 'close' && (this.humanControlledTasks.has(taskKey) || this.options.isHumanControlled?.(taskKey))) {
      return failure('INVALID_INPUT', 'The user currently controls this browser session. Wait for explicit handback before continuing.');
    }
    if (input.action === 'run_script') {
      const resolvedTarget = input.target ? undefined : this.options.resolveTarget?.(taskKey);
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
    const resolvedTarget = input.target ? undefined : this.options.resolveTarget?.(taskKey);
    const effectiveInput = input.target || !resolvedTarget ? input : { ...input, target: resolvedTarget };
    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, effectiveInput.sessionId);
      if (!session || session.closing) return failure('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      driver = await this.getDriver();
    } catch (error) {
      return failureFromError(error, signal);
    }
    session.lastUsedAt = Date.now();
    const previousOrigin = parseHttpOrigin(session.observation?.url);

    if (['navigate', 'close'].includes(input.action) || input.action === 'tabs' && input.operation !== 'list' || effectiveInput.target?.kind === 'attached_tab') {
      this.options.publishPreview?.(taskKey);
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
        if (obs.visual && this.options.uploadStaging) {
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
        if (endpointId && effectiveInput.target?.kind !== 'attached_tab' && Number.isSafeInteger(tabId) && tabId >= 0
          && page && (page.protocol === 'http:' || page.protocol === 'https:')) {
          this.options.publishPreview?.(taskKey, { endpointId, browserSessionId: session.id, tabId, origin: page.origin });
        }
        const liveHandle = driver.getLiveHandle?.(session.id);
        if (liveHandle && effectiveInput.target?.kind !== 'attached_tab') {
          this.options.publishManagedLive?.(taskKey, {
            browserSessionId: session.id,
            handle: liveHandle,
            url: session.observation.url,
            title: session.observation.title,
          });
        }
      }
      this.options.emit?.('browser.action.completed', { sessionId: session.id, receipt: withoutVisual(result.receipt) });
      if (result.receipt.observation) {
        this.options.emit?.('browser.observation.created', withoutVisual(result.receipt.observation));
      }
    } else if ('error' in result) {
      if (result.error.observation) session.observation = result.error.observation;
      this.options.emit?.('browser.session.failed', { sessionId: session.id, error: result.error });
    }
    return result;
  }

  hasSessions(): boolean { return this.sessionsByTask.size > 0; }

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
      this.options.publishManagedLive?.(session.taskKey, undefined);
      this.options.uploadStaging?.clearTaskUploads(session.taskKey);
      this.pinnedTasks.delete(session.taskKey);
      this.humanControlledTasks.delete(session.taskKey);
      this.scriptRepl.clearTaskState(session.taskKey);
      await this.driver?.closeSession(session.id, target);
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
  ): Promise<BrowserControlResult> {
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
        return failure('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user so the user can confirm switching sites.');
      }
      const result = await driver.navigate(session.id, input, signal);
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
      return failure('STALE_OBSERVATION', 'Observation revision is stale; call observe before retrying.', session.observation);
    }
    const target = findActionTarget(input, session.observation);
    const webMcpTool = input.action === 'webmcp_call'
      ? session.observation?.webMcpTools?.find((t) => t.name === input.toolName)
      : undefined;
    const risk = classifyBrowserRisk(input, target, webMcpTool);
    if (input.action === 'upload') {
      const invalidPath = this.invalidUploadPath(session.taskKey, input.paths);
      if (invalidPath) return failure('INVALID_INPUT', invalidPath);
    }
    const actionPolicy = this.evaluateActionPolicy(input, risk);
    if (actionPolicy === 'ask') {
      return failure(
        'POLICY_REQUIRES_USER',
        `Browser action requires user review (${risk}). Call request_user so the user can review and complete this step manually.`,
      );
    }
    if (actionPolicy === 'deny') {
      if (input.target?.kind === 'embedded_tab') {
        return failure(
          'POLICY_REQUIRES_USER',
          `Browser action is denied by embedded tab safety policy (${risk}). Call request_user so the user can review and complete this step manually.`,
        );
      }
      return failure('INVALID_INPUT', `Browser action is denied by policy (${risk}).`);
    }
    if (input.action === 'click' && target?.href) {
      const blocked = this.validateUrl(target.href, session.taskKey);
      if (blocked) return failure(blocked.code, blocked.reason);
      const crossDomainPolicy = this.crossDomainPolicy(session.observation?.url, target.href);
      if (crossDomainPolicy === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
      if (crossDomainPolicy === 'ask') {
        return failure('POLICY_REQUIRES_USER', 'Cross-domain navigation requires user confirmation. Call request_user so the user can confirm switching sites.');
      }
    }
    const result = await driver.perform(session.id, input, signal);
    return withRisk(this.validateRedirect(session.observation?.url ?? '', result, session.taskKey), risk);
  }

  /**
   * Locate a natural-language UI target via a dedicated Visual Grounder (UI-TARS / OmniParser / VLM)
   * and dispatch a trusted viewport click while enforcing BrowserRuntime risk, redirect, and HostFacts policies.
   */
  async executeClickVisual(
    taskKey: string,
    params: {
      target: string;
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

    // Step 1: Capture a live screenshot of the current tab.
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

    // Step 2: Ask the Visual Grounder for exact viewport coordinates.
    const viewport = {
      width: obs.viewport?.width ?? obs.visual.width ?? 1280,
      height: obs.viewport?.height ?? obs.visual.height ?? 720,
    };
    const grounder = this.options.visualGrounder ?? locateVisualTarget;
    let grounded;
    try {
      grounded = await grounder({
        target: targetDesc,
        visual: obs.visual,
        viewport,
        config: this.options.getAppConfig?.(),
        grounderConfig: this.options.getConfig().visualGrounder,
        agentId: params.agentId,
        signal,
      });
    } catch (error) {
      return failureFromError(error, signal);
    }
    if (!grounded.found || typeof grounded.x !== 'number' || typeof grounded.y !== 'number') {
      return failure('TARGET_NOT_FOUND', grounded.reason || `Visual grounder could not locate "${targetDesc}".`, obs);
    }

    // Step 3: Dispatch trusted viewport click directly via the active session/driver with full redirect & HostFacts verification.
    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, obs.sessionId);
      if (!session || session.closing) return failure('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      driver = await this.getDriver();
    } catch (error) {
      return failureFromError(error, signal);
    }

    const clickInput: BrowserPrimitiveInput = {
      action: 'click_at',
      sessionId: session.id,
      x: grounded.x,
      y: grounded.y,
      ...(params.expect ? { expect: params.expect } : {}),
    };
    const raw = await driver.perform(session.id, clickInput, signal).catch((err) => failureFromError(err, signal));
    const checked = this.constrainResult(withRisk(this.validateRedirect(obs.url, raw, taskKey), risk));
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
        groundedCoords: `${grounded.x},${grounded.y}`,
        ...(grounded.modelUsed ? { grounderModel: grounded.modelUsed } : {}),
      };
    } else if (checked.error.observation) {
      session.observation = checked.error.observation;
    }
    return checked;
  }

  private async executeSequence(
    driver: BrowserDriver,
    session: RuntimeSession,
    input: BrowserSequenceInput,
    signal?: AbortSignal,
  ): Promise<BrowserControlResult> {
    const config = this.options.getConfig();
    if (input.steps.length === 0 || input.steps.length > config.limits.maxSequenceLength) {
      return failure('INVALID_INPUT', `Sequence length must be between 1 and ${config.limits.maxSequenceLength}.`);
    }
    const startedAt = Date.now();
    const initialDocument = session.observation?.documentId;
    let revision = input.revision;
    let last: BrowserControlResult | undefined;
    let highestRisk: BrowserRiskLevel = 'draft';
    for (const step of input.steps) {
      const target = findActionTarget(step as BrowserActionInput, session.observation);
      const risk = classifyBrowserRisk(step as BrowserActionInput, target);
      if (riskRank(risk) > riskRank(highestRisk)) highestRisk = risk;
    }
    const sequencePolicy = this.evaluateActionPolicy(input, highestRisk);
    if (sequencePolicy === 'ask') {
      return failure(
        'POLICY_REQUIRES_USER',
        `Browser action requires user review (${highestRisk}). Call request_user so the user can review and complete this step manually.`,
      );
    }
    if (sequencePolicy === 'deny') {
      if (input.target?.kind === 'embedded_tab') {
        return failure(
          'POLICY_REQUIRES_USER',
          `Browser action is denied by embedded tab safety policy (${highestRisk}). Call request_user so the user can review and complete this step manually.`,
        );
      }
      return failure('INVALID_INPUT', `Browser action is denied by policy (${highestRisk}).`);
    }

    for (const [index, step] of input.steps.entries()) {
      const expect = step.expect ?? (index === input.steps.length - 1 ? input.expect : undefined);
      const primitive: BrowserPrimitiveInput = { ...step, sessionId: session.id, target: input.target, revision, expect };
      if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
      last = await this.dispatch(driver, session, primitive, signal);
      if (!last.ok) return last;
      if (riskRank(last.receipt.risk) > riskRank(highestRisk)) highestRisk = last.receipt.risk;
      const observation = last.receipt.observation;
      if (observation) {
        session.observation = observation;
        revision = observation.revision;
        if (index < input.steps.length - 1 && initialDocument && observation.documentId !== initialDocument) {
          return failure('STALE_OBSERVATION', 'Sequence stopped because navigation replaced the document.', observation);
        }
      }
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
      await driver.createSession(session.id);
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
  return ref ? observation?.nodes.find((node) => node.ref === ref) : undefined;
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
