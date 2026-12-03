import { randomUUID } from 'node:crypto';
import { isAbsolute, relative, resolve } from 'node:path';

import type {
  BrowserActionInput,
  BrowserControlResult,
  BrowserObservation,
  BrowserRiskLevel,
  BrowserSequenceInput,
  BrowserTarget,
} from '@xopcai/browser-control-contract';

import type { Config } from '../../config/schema.js';
import { checkPostRedirectUrl, assertBrowserUrlAllowed, containsApiKeyPattern } from '../url-policy.js';
import type { BrowserDriver, BrowserPrimitiveInput, ManagedBrowserLiveHandle } from '../drivers/browser-driver.js';
import { classifyBrowserRisk } from '../policy/browser-policy.js';

export interface BrowserRuntimeOptions {
  getConfig: () => Config['browser'];
  createDriver: () => Promise<BrowserDriver>;
  allowedUploadRoots?: string[];
  canRestoreSetupSession?: (taskKey: string, sessionId: string) => boolean;
  isTrustedSetupUrl?: (taskKey: string, url: string) => boolean;
  emit?: (type: string, payload: unknown) => void;
  publishPreview?: (taskKey: string, source?: { endpointId: string; browserSessionId: string; tabId: number; origin: string }) => void;
  publishManagedLive?: (taskKey: string, source?: { browserSessionId: string; handle: ManagedBrowserLiveHandle; url: string; title: string }) => void;
  isSessionPinned?: (taskKey: string) => boolean;
  isHumanControlled?: (taskKey: string) => boolean;
  resolveTarget?: (taskKey: string) => BrowserTarget | undefined;
  retainSessionsUntilStopped?: boolean;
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
  private connecting?: Promise<BrowserDriver>;
  private readonly opening = new Map<string, Promise<RuntimeSession>>();
  private sessionsByTask = new Map<string, RuntimeSession>();
  private readonly activeActions = new Map<string, Promise<unknown>>();
  private readonly pinnedTasks = new Set<string>();
  private readonly humanControlledTasks = new Set<string>();

  constructor(private readonly options: BrowserRuntimeOptions) {}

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
    const resolvedTarget = input.target ? undefined : this.options.resolveTarget?.(taskKey);
    const effectiveInput = input.target || !resolvedTarget ? input : { ...input, target: resolvedTarget };
    let session: RuntimeSession | null;
    let driver: BrowserDriver;
    try {
      session = await this.resolveSession(taskKey, effectiveInput.sessionId);
      if (!session || session.closing) return failure('SESSION_NOT_FOUND', 'The browser session is unavailable for this task.');
      driver = await this.getDriver();
    } catch (error) {
      return failure('DRIVER_UNAVAILABLE', error instanceof Error ? error.message : String(error));
    }
    session.lastUsedAt = Date.now();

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
        return failure('DRIVER_UNAVAILABLE', error instanceof Error ? error.message : String(error));
      }
    })();
    this.activeActions.set(taskKey, actionPromise);
    let result: BrowserControlResult;
    try {
      result = await actionPromise;
    } finally {
      if (this.activeActions.get(taskKey) === actionPromise) this.activeActions.delete(taskKey);
    }

    if (result.ok) {
      if (result.receipt.observation) {
        session.observation = result.receipt.observation;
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
    }
    await this.driver?.disconnect();
    this.driver = null;
    this.sessionsByTask.clear();
    this.pinnedTasks.clear();
    this.humanControlledTasks.clear();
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
      this.pinnedTasks.delete(session.taskKey);
      this.humanControlledTasks.delete(session.taskKey);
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
      if (blocked) return failure('BLOCKED_URL', blocked);
      const crossDomainPolicy = this.crossDomainPolicy(session.observation?.url, input.url);
      if (crossDomainPolicy === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
      const result = await driver.navigate(session.id, input, signal);
      return this.validateRedirect(input.url, result, session.taskKey);
    }
    if (input.action === 'tabs') {
      if (input.url) {
        const blocked = this.validateUrl(input.url, session.taskKey);
        if (blocked) return failure('BLOCKED_URL', blocked);
        const crossDomainPolicy = this.crossDomainPolicy(session.observation?.url, input.url);
        if (crossDomainPolicy === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
      }
      const result = await driver.tabs(session.id, input, signal);
      if (!input.url || !result.ok) return result;
      const finalUrl = result.receipt.tabs?.find((tab) => tab.active)?.url;
      const blocked = finalUrl ? this.blockedRedirect(finalUrl, session.taskKey) : 'The created tab did not report its final URL.';
      return blocked ? failure('BLOCKED_URL', blocked) : result;
    }
    if (input.action === 'sequence') return this.executeSequence(driver, session, input, signal);

    if (input.action === 'resolve') return driver.perform(session.id, input, signal);
    const target = findActionTarget(input, session.observation);
    const risk = classifyBrowserRisk(input, target);
    if (input.action === 'upload') {
      const invalidPath = this.invalidUploadPath(input.paths);
      if (invalidPath) return failure('INVALID_INPUT', invalidPath);
    }
    if (this.actionDenied(input, risk)) {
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
      if (blocked) return failure('BLOCKED_URL', blocked);
      if (this.crossDomainPolicy(session.observation?.url, target.href) === 'deny') return failure('BLOCKED_URL', 'Cross-domain navigation is denied by policy.');
    }
    const result = await driver.perform(session.id, input, signal);
    return withRisk(this.validateRedirect(session.observation?.url ?? '', result, session.taskKey), risk);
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
    const initialDocument = session.observation?.documentId;
    let revision = input.revision;
    let last: BrowserControlResult | undefined;
    let highestRisk: BrowserRiskLevel = 'draft';
    for (const step of input.steps) {
      const target = findActionTarget(step as BrowserActionInput, session.observation);
      const risk = classifyBrowserRisk(step as BrowserActionInput, target);
      if (riskRank(risk) > riskRank(highestRisk)) highestRisk = risk;
    }
    if (this.actionDenied(input, highestRisk)) return failure('INVALID_INPUT', `Browser action is denied by policy (${highestRisk}).`);

    for (const step of input.steps) {
      const primitive = { ...step, sessionId: session.id, revision } as BrowserPrimitiveInput;
      if (signal?.aborted) return failure('ABORTED', 'Operation was aborted.');
      last = await driver.perform(session.id, primitive, signal);
      if (!last.ok) return last;
      const observation = last.receipt.observation;
      if (observation) {
        session.observation = observation;
        revision = observation.revision;
        if (initialDocument && observation.documentId !== initialDocument) {
          return failure('STALE_OBSERVATION', 'Sequence stopped because navigation replaced the document.', observation);
        }
      }
    }
    if (!last?.ok) return failure('INVALID_INPUT', 'Sequence did not execute.');
    return {
      ok: true,
      receipt: { ...last.receipt, action: 'sequence', risk: highestRisk },
    };
  }

  private actionDenied(input: BrowserActionInput, risk: BrowserRiskLevel): boolean {
    const security = this.options.getConfig().security;
    const policy = input.action === 'upload' ? security.uploads : security.consequentialActions;
    return policy === 'deny' && ['external_effect', 'destructive', 'sensitive'].includes(risk);
  }

  private validateUrl(url: string, taskKey: string): string | null {
    if (containsApiKeyPattern(url)) return 'URL contains a credential-like value.';
    try {
      const host = new URL(url).hostname.toLowerCase();
      const allowed = this.options.getConfig().security.allowedPrivateHosts
        .some((candidate) => candidate.toLowerCase() === host)
        || this.options.isTrustedSetupUrl?.(taskKey, url) === true;
      assertBrowserUrlAllowed(url, { privateHostAllowed: allowed });
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  private validateRedirect(requestedUrl: string, result: BrowserControlResult, taskKey: string): BrowserControlResult {
    if (!result.ok || !result.receipt.observation) return result;
    const finalUrl = result.receipt.observation.url;
    if (finalUrl === requestedUrl) return result;
    const blocked = this.blockedRedirect(finalUrl, taskKey);
    return blocked ? failure('BLOCKED_URL', blocked, result.receipt.observation) : result;
  }

  private blockedRedirect(finalUrl: string, taskKey: string): string | undefined {
    try {
      const host = new URL(finalUrl).hostname.toLowerCase();
      const allowed = this.options.getConfig().security.allowedPrivateHosts
        .some((candidate) => candidate.toLowerCase() === host)
        || this.options.isTrustedSetupUrl?.(taskKey, finalUrl) === true;
      return checkPostRedirectUrl(finalUrl, { privateHostAllowed: allowed });
    } catch {
      return 'Browser returned an invalid final URL.';
    }
  }

  private crossDomainPolicy(currentUrl: string | undefined, nextUrl: string): 'allow' | 'deny' {
    if (!currentUrl || currentUrl === 'about:blank') return 'allow';
    try {
      if (new URL(currentUrl).hostname === new URL(nextUrl).hostname) return 'allow';
    } catch {
      return 'allow';
    }
    return this.options.getConfig().security.crossDomainNavigation;
  }

  private invalidUploadPath(paths: string[]): string | null {
    const roots = this.options.allowedUploadRoots ?? [];
    if (roots.length === 0) return 'File uploads are unavailable because no upload root is configured.';
    const normalizedRoots = roots.map((root) => resolve(root));
    const invalid = paths.find((path) => {
      if (!isAbsolute(path)) return true;
      const absolute = resolve(path);
      return !normalizedRoots.some((root) => {
        const child = relative(root, absolute);
        return child === '' || (!child.startsWith('..') && !isAbsolute(child));
      });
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
    await driver.createSession(session.id);
    this.sessionsByTask.set(taskKey, session);
    this.options.emit?.('browser.session.started', { sessionId: session.id, taskKey, driver: driver.kind });
    return session;
  }

  private async getDriver(): Promise<BrowserDriver> {
    if (this.driver) return this.driver;
    if (this.connecting) return this.connecting;
    this.connecting = this.options.createDriver().then(async (driver) => {
      await driver.connect();
      this.driver = driver;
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

function withoutVisual<T>(value: T): T {
  if (!value || typeof value !== 'object') return value;
  return JSON.parse(JSON.stringify(value, (key, child) => key === 'visual' ? undefined : child)) as T;
}
