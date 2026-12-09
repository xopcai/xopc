import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { z } from 'zod';
import {
  ActionEnvelopeSchema, computerActionInputCount, computerActionInputs, ComputerCommandSchema, COMPUTER_FRAME_MAX_BYTES, COMPUTER_FRAME_MAX_PIXELS,
  type ComputerPreviewActivity, type ComputerAction, type ComputerAxBatchStep, type ComputerAxQuery, type ComputerBounds,
  type ComputerCommand, type ComputerDeliveryMode, type ComputerModelBinding, type ComputerOcrBlock,
  type ComputerObservation, type ComputerReceipt, type ComputerTarget, type ComputerApp, type ComputerWindow, type ComputerInputTiming,
} from '@xopcai/computer-control-contract';
import { ComputerConfigSchema, type ComputerConfig } from './config.js';
import type { ComputerNativeTiming } from './diagnostics.js';
import { ComputerTargetError, ComputerOperationError, computerDiagnostic, type ComputerDiagnosticSchema } from './errors.js';
import { ComputerStabilityTracker } from './stability-diagnostics.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('ComputerBroker');

export interface DriverObservation {
  target: ComputerTarget;
  summary: string;
  fullSummary?: string;
  focusedEditableRef?: string;
  stateDigest: string;
  /** Semantic + geometry digest (excludes raw pixels) for HCU live-layout guard. */
  layoutDigest?: string;
  scaleFactor?: number;
  imageToWindow?: [number, number, number, number, number, number];
  image: Uint8Array;
  mimeType: 'image/png' | 'image/jpeg';
  imageWidth: number;
  imageHeight: number;
}

/** The driver confirmed that no step of this action began dispatch. */
export class ComputerDriverNotDispatchedError extends Error {}

export interface ComputerDriver {
  getPreparationState?(): { startedAt: number } | undefined;
  discover(query: string, signal: AbortSignal): Promise<Array<{ appId: string; name: string; running: boolean }>>;
  validateAction?(action: ComputerAction): void;
  requiresStableEditableFocus?(): boolean;
  resolveTarget(appId: string, signal: AbortSignal, options: { prepare: boolean; windowRef?: string }): Promise<ComputerTarget>;
  resolveTakeoverTarget?(target: ComputerTarget, signal: AbortSignal): Promise<ComputerTarget>;
  observe(target: ComputerTarget, signal: AbortSignal): Promise<DriverObservation>;
  perform(target: ComputerTarget, action: ComputerAction, signal: AbortSignal,
    onProgress?: (index: number, dispatch: 'notStarted' | 'started' | 'completed' | 'unknown') => void): Promise<void>;
  axQuery?(target: ComputerTarget, query: ComputerAxQuery, signal: AbortSignal): Promise<{ elementsComplete: boolean; elements: Array<Record<string, unknown>> }>;
  inspectAxActionContext?(target: ComputerTarget, signal: AbortSignal): Promise<{ summary: string; layoutDigest: string }>;
  axBatch?(target: ComputerTarget, steps: ComputerAxBatchStep[], signal: AbortSignal, expectedLayoutDigest?: string): Promise<{
    ok: boolean;
    steps: Array<{ index: number; dispatch: 'notStarted' | 'started' | 'completed' | 'unknown'; errorCode?: string }>;
    diff?: Record<string, unknown>;
    errorCode?: string;
  }>;
  guiZoom?(target: ComputerTarget, region: ComputerBounds, signal: AbortSignal): Promise<{
    bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg'; width: number; height: number;
    scaleFactor: number; imageToWindow: [number, number, number, number, number, number]; region: ComputerBounds;
  }>;
  ocrRead?(target: ComputerTarget, region: ComputerBounds | undefined, signal: AbortSignal): Promise<ComputerOcrBlock[]>;
  setDeliveryMode?(mode: ComputerDeliveryMode, signal?: AbortSignal): Promise<void>;
  syncScope?(allowedAppIds: string[], deliveryMode: ComputerDeliveryMode): Promise<void>;
  getLastInputTiming?(): ComputerInputTiming | undefined;
  focusTarget?(target: ComputerTarget, signal: AbortSignal): Promise<void>;
  validatePreviewTarget?(target: ComputerTarget, signal: AbortSignal): Promise<void>;
  validateTakeoverWindow?(target: ComputerTarget, signal: AbortSignal): Promise<void>;
  /** Must finish only after no further input can be dispatched. */
  stop(): Promise<void>;
  /** Quiescent broker-only release: discard target state, retain private transport briefly. */
  idle?(): Promise<void>;
}
export type ComputerApproval =
  | { kind: 'session'; id: string; appId: string; appName: string; mode: 'observe' | 'control'; prepare: boolean; model: ComputerModelBinding }
  | { kind: 'action'; id: string; target: ComputerTarget; action: ComputerAction; observationSummary?: string };
export interface ComputerBrokerHost {
  /** Hosts exposing a separate approval UI may opt into the legacy held-action protocol. */
  deferApproval?: boolean;
  requestApproval(request: ComputerApproval, signal: AbortSignal): Promise<boolean>;
  isVisible(): boolean;
  onStateChange?(): void;
}
type Status = 'pending_authorization' | 'ready' | 'running' | 'pending_action' | 'paused' | 'stopped';
interface Session {
  id: string; owner: string; appId: string; model: ComputerModelBinding;
  appRef: string; mode: 'observe' | 'control'; prepare: boolean; windowRef?: string; takeoverTargetRef?: string;
  deliveryMode: ComputerDeliveryMode;
  grantId: string; generation: number; status: Status; createdAt: number; touchedAt: number;
  controller: AbortController; target?: ComputerTarget; observation?: ComputerObservation;
  targets: Map<string, ComputerTarget>;
  activeTargetKey?: string;
  pendingAppId?: string;
  fullObservationSummary?: string;
  receipts: Map<string, { digest: string; receipt: ComputerReceipt }>;
  preparation?: Promise<void>;
  pending?: { envelope: import('@xopcai/computer-control-contract').ActionEnvelope; digest: string; approved?: boolean; decision?: Promise<void> };
  actions: number;
  errorCode?: string;
  activity?: ComputerPreviewActivity;
  windows?: ComputerWindow[];
}
export interface BrokerResult {
  status: Status;
  sessionId: string;
  brokerEpoch: string;
  generation: number;
  grantId?: string;
  deliveryMode?: ComputerDeliveryMode;
  activeTargetKey?: string;
  boundTargets?: Array<{ targetKey: string; appId: string; windowId: string; width: number; height: number }>;
  observation?: ComputerObservation;
  receipt?: ComputerReceipt;
  nativeMs?: ComputerNativeTiming;
  diagnostic?: z.infer<typeof ComputerDiagnosticSchema>;
  errorCode?: string;
  apps?: ComputerApp[];
  windows?: ComputerWindow[];
  axQuery?: { elementsComplete: boolean; elements: Array<Record<string, unknown>> };
  axDiff?: Record<string, unknown>;
  ocrBlocks?: ComputerOcrBlock[];
  zoom?: { width: number; height: number; scaleFactor: number; imageToWindow: [number, number, number, number, number, number]; region: ComputerBounds };
  frame?: { bytes: Uint8Array; mimeType: 'image/png' | 'image/jpeg' };
}

/** Host-only authority; never serialize target identities or the session signal. */
export interface ComputerPreviewAuthority {
  conversationId: string; runId?: string; computerSessionId: string; brokerEpoch: string;
  appName: string; status: string; activity?: ComputerPreviewActivity; target?: ComputerTarget; signal: AbortSignal;
}

export interface ComputerTakeoverReservation {
  target: ComputerTarget;
  targetReference: string;
  signal: AbortSignal;
  validateTarget(): Promise<void>;
  release(returnToAgent?: boolean): Promise<void>;
}

/** Main-process-only authority. Never expose this object or its approval hook to a renderer. */
export class ComputerBroker {
  readonly epoch = randomUUID();
  private session?: Session;
  private busy = false;
  private stopping?: Promise<void>;
  private takeover?: { sessionId: string; controller: AbortController; agentReleased: boolean };
  private readonly returnedTargets = new Map<string, { owner: string; target: ComputerTarget; name: string; expiresAt: number }>();
  private discovery?: { controller: AbortController; owner: string; id: string };
  private readonly apps = new Map<string, { owner: string; appId: string; name: string; expires: number }>();
  private readonly config: ComputerConfig;
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly driver: ComputerDriver, private readonly host: ComputerBrokerHost, config: Partial<ComputerConfig> = {}, private readonly now = Date.now, private readonly durationNow = now === Date.now ? () => performance.now() : now) {
    this.config = ComputerConfigSchema.parse(config);
    this.timer = setInterval(() => {
      const s = this.session;
      for (const [ref, entry] of this.returnedTargets) if (entry.expiresAt <= this.now()) this.returnedTargets.delete(ref);
      if (s && this.takeover && !this.takeover.controller.signal.aborted && (this.expired(s) || !this.host.isVisible())) {
        void this.stop(!this.host.isVisible() ? 'COMPUTER_LOCAL_UI_REQUIRED' : undefined).catch(() => {});
      }
      if (s && s.status !== 'stopped' && (this.expired(s) || !this.host.isVisible())) void this.stop(!this.host.isVisible() ? 'COMPUTER_LOCAL_UI_REQUIRED' : undefined).catch(() => {});
    }, 1000);
    this.timer.unref?.();
  }
  private expired(s: Session): boolean {
    if (this.now() - s.createdAt >= this.config.maxSessionDurationMs) return true;
    if (this.takeover?.sessionId === s.id) return false;
    return this.now() - s.touchedAt >= this.config.idleGrantTtlMs;
  }
  private result(s: Session): BrokerResult {
    const boundTargets = [...s.targets.entries()].map(([targetKey, t]) => ({
      targetKey, appId: t.appId, windowId: t.windowId, width: t.width, height: t.height,
    }));
    return { sessionId: s.id, brokerEpoch: this.epoch, generation: s.generation, status: s.status,
      ...(s.errorCode ? { errorCode: s.errorCode } : {}),
      ...(s.windows ? { windows: s.windows } : {}),
      ...(s.status === 'ready' ? { grantId: s.grantId } : {}),
      ...(s.deliveryMode !== 'background' ? { deliveryMode: s.deliveryMode } : {}),
      ...(s.activeTargetKey ? { activeTargetKey: s.activeTargetKey } : {}),
      ...(boundTargets.length > 1 ? { boundTargets } : {}) };
  }
  private active(s: Session): void {
    if (!this.host.isVisible()) { s.errorCode ??= 'COMPUTER_LOCAL_UI_REQUIRED'; throw new Error('COMPUTER_LOCAL_UI_REQUIRED'); }
    if (this.session !== s || s.controller.signal.aborted || this.expired(s)) throw new Error('COMPUTER_GRANT_REVOKED');
  }
  /** Settings-only app catalog. It never returns window contents or task-bound refs. */
  async listAppsForSettings(): Promise<Array<{ appId: string; name: string; running: boolean }>> {
    if (this.takeover || this.busy || this.discovery || this.stopping || (this.session && this.session.status !== 'stopped')) throw new Error('COMPUTER_BUSY');
    this.busy = true;
    try { return await this.driver.discover('', AbortSignal.timeout(15_000)); }
    finally { try { await this.driver.stop(); } finally { this.busy = false; } }
  }
  async command(raw: ComputerCommand): Promise<BrokerResult> {
    const command = ComputerCommandSchema.parse(raw);
    const takeover = this.takeover;
    if (takeover) {
      const s = this.session;
      if (s?.id === takeover.sessionId && s.id === command.sessionId && s.owner === command.owner
        && (command.op === 'release' || command.op === 'status')) {
        if (command.op === 'release') {
          await this.stopping;
          if (!takeover.agentReleased) throw new Error('COMPUTER_TAKEOVER_RELEASE_UNCONFIRMED');
        }
        return this.result(s);
      }
      throw new Error('COMPUTER_TAKEOVER_ACTIVE');
    }
    if (command.op === 'discover') return this.discover(command);
    if (command.op === 'open') return this.open(command);
    const s = this.session;
    if (!s || s.id !== command.sessionId || s.owner !== command.owner) throw new Error('COMPUTER_SESSION_NOT_FOUND');
    if (command.op === 'release') { await this.stop(undefined, !this.busy && s.status === 'ready'); return this.result(s); }
    if (command.op === 'status') return this.result(s);
    if (command.op === 'settle') {
      const decision = s.status === 'pending_authorization' ? s.preparation : s.pending?.decision;
      if (decision) await this.awaitDecision(s, decision);
      return this.result(s);
    }
    this.active(s);
    if (s.takeoverTargetRef && ['add_window', 'switch_window'].includes(command.op)) throw new Error('COMPUTER_TAKEOVER_TARGET_CHANGED');
    if (s.takeoverTargetRef && !s.observation && !['observe', 'set_delivery_mode'].includes(command.op)) {
      throw new Error('COMPUTER_STALE_OBSERVATION');
    }
    if (this.busy || (s.status !== 'ready' && s.status !== 'pending_action')) throw new Error('COMPUTER_NOT_READY');
    this.busy = true;
    try {
      if (command.op === 'observe') {
        if (s.pending) throw new Error('COMPUTER_ACTION_PENDING');
        return await this.observe(s);
      }
      if (command.op === 'add_window') {
        return await this.addWindow(s, command);
      }
      if (command.op === 'switch_window') {
        return await this.switchWindow(s, command.targetKey);
      }
      if (command.op === 'set_delivery_mode') {
        if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
        await this.driver.setDeliveryMode?.(command.deliveryMode, s.controller.signal);
        this.active(s);
        s.deliveryMode = command.deliveryMode;
        s.touchedAt = this.now();
        return this.result(s);
      }
      if (command.op === 'ax_query') {
        if (!this.driver.axQuery) throw new Error('COMPUTER_DRIVER_CAPABILITY_UNSUPPORTED');
        const axQuery = await this.driver.axQuery(s.target!, command.query, s.controller.signal);
        s.touchedAt = this.now();
        return { ...this.result(s), axQuery };
      }
      if (command.op === 'ax_batch') {
        return await this.axBatch(s, command);
      }
      if (command.op === 'gui_zoom') {
        if (!this.driver.guiZoom) throw new Error('COMPUTER_DRIVER_CAPABILITY_UNSUPPORTED');
        const zoomed = await this.driver.guiZoom(s.target!, command.region, s.controller.signal);
        s.touchedAt = this.now();
        return {
          ...this.result(s),
          zoom: {
            width: zoomed.width, height: zoomed.height, scaleFactor: zoomed.scaleFactor,
            imageToWindow: zoomed.imageToWindow, region: zoomed.region,
          },
          frame: { bytes: zoomed.bytes, mimeType: zoomed.mimeType },
        };
      }
      if (command.op === 'ocr_read') {
        if (!this.driver.ocrRead) throw new Error('COMPUTER_DRIVER_CAPABILITY_UNSUPPORTED');
        const ocrBlocks = await this.driver.ocrRead(s.target!, command.region, s.controller.signal);
        s.touchedAt = this.now();
        return { ...this.result(s), ocrBlocks };
      }
      return await this.act(s, command.envelope);
    } finally { this.busy = false; this.host.onStateChange?.(); }
  }
  private async discover(command: Extract<ComputerCommand, { op: 'discover' }>): Promise<BrokerResult> {
    if (!this.config.enabled) throw new Error('COMPUTER_DISABLED');
    if (!this.host.isVisible()) throw new Error('COMPUTER_LOCAL_UI_REQUIRED');
    if (this.busy || this.discovery || this.stopping || (this.session && this.session.status !== 'stopped' && (this.session.owner !== command.owner || this.session.status !== 'ready'))) throw new Error('COMPUTER_BUSY');
    const controller = new AbortController(); this.discovery = { controller, owner: command.owner, id: command.sessionId }; this.busy = true;
    try {
      const found = await this.driver.discover(command.query, controller.signal);
      controller.signal.throwIfAborted();
      if (!this.host.isVisible()) throw new Error('COMPUTER_LOCAL_UI_REQUIRED');
      for (const [ref, app] of this.apps) if (app.owner === command.owner || app.expires <= this.now()) this.apps.delete(ref);
      const apps = found.slice(0, 100).map(app => {
        const appRef = randomUUID();
        this.apps.set(appRef, { owner: command.owner, appId: app.appId, name: app.name, expires: this.now() + 300_000 });
        return { appRef, name: app.name, running: app.running };
      });
      while (this.apps.size > 500) this.apps.delete(this.apps.keys().next().value!);
      return { status: 'ready', sessionId: command.sessionId, brokerEpoch: this.epoch, generation: 0, apps };
    } finally {
      try { if (!this.session || this.session.status === 'stopped') { if (!controller.signal.aborted && this.driver.idle) await this.driver.idle(); else await this.driver.stop(); } }
      finally { this.discovery = undefined; this.busy = false; }
    }
  }
  private async open(command: Extract<ComputerCommand, { op: 'open' }>): Promise<BrokerResult> {
    if (!this.config.enabled) throw new Error('COMPUTER_DISABLED');
    if (!this.host.isVisible()) throw new Error('COMPUTER_LOCAL_UI_REQUIRED');
    if (this.stopping) throw new Error('COMPUTER_STOPPING');
    if (this.discovery || this.busy) throw new Error('COMPUTER_BUSY');
    if (this.session && this.session.status !== 'stopped') {
      const s = this.session;
      if (s.id !== command.sessionId || s.owner !== command.owner || s.appRef !== command.appRef || s.mode !== command.mode || s.prepare !== command.prepare || s.windowRef !== command.windowRef || JSON.stringify(s.model) !== JSON.stringify(command.model)) throw new Error('COMPUTER_DEVICE_BUSY');
      return this.result(s);
    }
    const takeoverTargetRef = command.appRef.startsWith('takeover:') ? command.appRef.slice('takeover:'.length) : undefined;
    const returned = takeoverTargetRef ? this.returnedTargets.get(takeoverTargetRef) : undefined;
    if (takeoverTargetRef !== undefined && (!returned || returned.owner !== command.owner || returned.expiresAt <= this.now()
      || command.prepare || command.windowRef || !this.driver.resolveTakeoverTarget)) throw new Error('COMPUTER_TAKEOVER_TARGET_CHANGED');
    const app = returned ? { owner: returned.owner, appId: returned.target.appId, name: returned.name, expires: returned.expiresAt }
      : this.apps.get(command.appRef);
    if (!app || app.owner !== command.owner || app.expires <= this.now()) throw new Error('COMPUTER_APP_REF_EXPIRED');
    const s: Session = { id: command.sessionId, owner: command.owner, appId: app.appId, model: command.model,
      appRef: command.appRef, mode: command.mode, prepare: command.prepare, windowRef: command.windowRef, takeoverTargetRef,
      deliveryMode: command.deliveryMode ?? 'background',
      grantId: randomUUID(), generation: 0, status: 'pending_authorization', createdAt: this.now(), touchedAt: this.now(),
      controller: new AbortController(), targets: new Map(), receipts: new Map(), actions: 0 };
    this.session = s;
    // Catalog metadata is discoverable, but window contents and preparation require consent.
    const preparation = this.host.requestApproval({ kind: 'session', id: s.id, appId: s.appId, appName: app.name, mode: s.mode, prepare: s.prepare, model: s.model }, s.controller.signal).then(async (approved) => {
      this.active(s);
      if (!approved) { await this.stop(); return; }
      if (s.deliveryMode !== 'background') await this.driver.setDeliveryMode?.(s.deliveryMode, s.controller.signal);
      s.target = returned ? await this.driver.resolveTakeoverTarget!(returned.target, s.controller.signal)
        : await this.driver.resolveTarget(s.appId, s.controller.signal, { prepare: s.prepare, windowRef: s.windowRef });
      this.active(s);
      if (s.target.appId !== s.appId) throw new Error('COMPUTER_TARGET_MISMATCH');
      const key = `${s.target.appId}:${s.target.windowId}`;
      s.targets.set(key, s.target);
      s.activeTargetKey = key;
      s.status = 'ready'; s.touchedAt = this.now();
    }).catch((error) => {
      if (this.session !== s) return;
      s.errorCode = error instanceof Error && /^COMPUTER_[A-Z_]+$/.test(error.message) ? error.message : 'COMPUTER_NATIVE_SETUP_FAILED';
      if (error instanceof ComputerTargetError) s.windows = error.windows;
      return this.stop().catch(() => {});
    }).finally(() => this.host.onStateChange?.());
    s.preparation = preparation;
    if (!this.host.deferApproval) await this.awaitDecision(s, preparation);
    return this.result(s);
  }
  private async awaitDecision<T>(s: Session, decision: Promise<T>): Promise<T | undefined> {
    if (s.controller.signal.aborted) return;
    let abort!: () => void;
    const cancelled = new Promise<undefined>(resolve => {
      abort = () => resolve(undefined);
      s.controller.signal.addEventListener('abort', abort, { once: true });
    });
    try { return await Promise.race([decision, cancelled]); }
    finally { s.controller.signal.removeEventListener('abort', abort); }
  }
  private async addWindow(s: Session, command: Extract<ComputerCommand, { op: 'add_window' }>): Promise<BrokerResult> {
    const app = this.apps.get(command.appRef);
    if (!app || app.owner !== command.owner || app.expires <= this.now()) throw new Error('COMPUTER_APP_REF_EXPIRED');
    s.pendingAppId = app.appId;
    try {
      const approved = await this.host.requestApproval({
        kind: 'session', id: s.id, appId: app.appId, appName: app.name, mode: s.mode, prepare: command.prepare, model: s.model,
      }, s.controller.signal);
      this.active(s);
      if (!approved) throw new Error('COMPUTER_APP_NOT_AUTHORIZED');
      const target = await this.driver.resolveTarget(app.appId, s.controller.signal, { prepare: command.prepare, windowRef: command.windowRef });
      this.active(s);
      if (target.appId !== app.appId) throw new Error('COMPUTER_TARGET_MISMATCH');
      const key = `${target.appId}:${target.windowId}`;
      const appIds = new Set([...s.targets.values()].map(bound => bound.appId));
      appIds.add(target.appId);
      await this.driver.syncScope?.([...appIds], s.deliveryMode);
      this.active(s);
      s.targets.set(key, target);
      s.target = target;
      s.appId = target.appId;
      s.activeTargetKey = key;
      s.observation = undefined;
      s.fullObservationSummary = undefined;
      s.touchedAt = this.now();
      return this.result(s);
    } finally {
      s.pendingAppId = undefined;
    }
  }
  private async switchWindow(s: Session, targetKey: string): Promise<BrokerResult> {
    const next = s.targets.get(targetKey);
    if (!next) throw new Error('COMPUTER_WINDOW_REQUIRED');
    s.target = next;
    s.appId = next.appId;
    s.activeTargetKey = targetKey;
    s.observation = undefined;
    s.fullObservationSummary = undefined;
    s.touchedAt = this.now();
    return this.result(s);
  }
  private async axBatch(s: Session, command: Extract<ComputerCommand, { op: 'ax_batch' }>): Promise<BrokerResult> {
    if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
    if (command.generation !== s.generation || command.grantId !== s.grantId) throw new Error('COMPUTER_STALE_ACTION');
    if (!this.driver.axBatch) throw new Error('COMPUTER_DRIVER_CAPABILITY_UNSUPPORTED');
    const digest = createHash('sha256').update(JSON.stringify(command.steps)).digest('hex');
    const previous = s.receipts.get(command.actionId);
    if (previous) {
      if (previous.digest !== digest) throw new Error('COMPUTER_ACTION_ID_REUSED');
      return { ...this.result(s), receipt: previous.receipt };
    }
    if (s.actions + command.steps.length > this.config.maxActionsPerSession) throw new Error('COMPUTER_ACTION_BUDGET');
    const actions = command.steps.filter(step => step.kind !== 'waitUntil');
    let expectedLayoutDigest: string | undefined;
    if (actions.length) {
      if (!this.driver.inspectAxActionContext) throw new Error('COMPUTER_DRIVER_CAPABILITY_UNSUPPORTED');
      const context = await this.driver.inspectAxActionContext(s.target!, s.controller.signal);
      const { elements } = JSON.parse(context.summary) as { elements: Array<Record<string, unknown>> };
      const visibleRefs = new Set(elements.filter(element => element.offscreen !== true && element.enabled !== false).map(element => element.ref));
      if (actions.some(action => !visibleRefs.has(action.ref))) throw new Error('COMPUTER_STALE_ELEMENT_REF');
      expectedLayoutDigest = context.layoutDigest;
      for (const action of actions) {
        this.active(s);
        const approved = await this.host.requestApproval({
          kind: 'action', id: command.actionId, target: s.target!, action, observationSummary: context.summary,
        }, s.controller.signal);
        this.active(s);
        if (!approved) { await this.stop(); return this.result(s); }
      }
    }
    const receipt: ComputerReceipt = {
      actionId: command.actionId,
      inputCount: command.steps.length,
      steps: command.steps.map((_, index) => ({ index, dispatch: 'notStarted' as const })),
      dispatch: 'started', outcome: 'unknown', verification: 'none',
    };
    s.receipts.set(command.actionId, { digest, receipt });
    s.actions += command.steps.length;
    s.observation = undefined;
    s.fullObservationSummary = undefined;
    s.status = 'running';
    try {
      const res = await this.driver.axBatch(s.target!, command.steps, s.controller.signal, expectedLayoutDigest);
      this.active(s);
      if (res.steps.length !== command.steps.length) throw new Error('COMPUTER_RECEIPT_MISMATCH');
      receipt.steps = res.steps;
      receipt.dispatch = res.steps.every(step => step.dispatch === 'completed') ? 'completed'
        : res.steps.every(step => step.dispatch === 'notStarted') ? 'notStarted' : 'unknown';
      const hasVerifiedOutcome = res.ok && command.steps.every(step => step.kind === 'setValue' || step.kind === 'waitUntil');
      receipt.outcome = hasVerifiedOutcome ? 'applied' : 'unknown';
      receipt.verification = hasVerifiedOutcome ? 'semantic' : 'none';
      if (res.errorCode) receipt.errorCode = res.errorCode;
      s.status = 'ready';
      s.touchedAt = this.now();
      return {
        ...this.result(s),
        receipt,
        ...(res.diff ? { axDiff: res.diff } : {}),
        ...(res.errorCode ? { errorCode: res.errorCode } : {}),
      };
    } catch (error) {
      if (receipt.dispatch === 'started') receipt.dispatch = 'unknown';
      receipt.errorCode = error instanceof Error && /^COMPUTER_[A-Z_0-9]+$/.test(error.message) ? error.message : 'COMPUTER_SEMANTIC_ACTION_UNCONFIRMED';
      s.errorCode = receipt.errorCode;
      await this.stop().catch(() => {});
      return { ...this.result(s), receipt };
    }
  }
  private async observe(s: Session, afterAction?: ComputerAction['kind']): Promise<BrokerResult> {
    s.activity = { phase: 'observing', ...(afterAction ? { action: afterAction } : {}) };
    this.host.onStateChange?.();
    let frame: DriverObservation | undefined;
    try {
    let activeFrame = await this.driver.observe(s.target!, s.controller.signal);
    frame = activeFrame;
    const validateFrame = () => {
      this.active(s);
      if (activeFrame.target.appId !== s.appId || activeFrame.target.processIdentity !== s.target!.processIdentity || activeFrame.target.windowId !== s.target!.windowId) throw new Error('COMPUTER_TARGET_CHANGED');
      if (activeFrame.image.byteLength > COMPUTER_FRAME_MAX_BYTES || activeFrame.imageWidth * activeFrame.imageHeight > COMPUTER_FRAME_MAX_PIXELS) throw new Error('COMPUTER_FRAME_LIMIT');
    };
    validateFrame();
    // Legacy pixel-hash drivers require repeated exact pixel snapshots for editable fields.
    // HCU drivers supply `layoutDigest` (semantic + geometry guard) and skip brittle pixel polling.
    let editable = false;
    if (!activeFrame.layoutDigest) {
      try {
        const data = JSON.parse(activeFrame.summary);
        editable = Array.isArray(data.elements) && data.elements.some((e: Record<string, unknown>) =>
          ['AXTextField', 'AXTextArea'].includes(String(e.role)) && e.in_web_content !== true);
      } catch { /* Missing structured context keeps the ordinary capture path. */ }
    }
    if (editable) {
      let stable = false;
      const stability = new ComputerStabilityTracker(afterAction ? 'post_action' : 'initial_capture', afterAction);
      const fingerprint = () => JSON.stringify([activeFrame.stateDigest, activeFrame.target]);
      const seen = new Set([fingerprint()]);
      for (let sample = 0; sample < 5; sample++) {
        this.active(s);
        await delay(100, undefined, { signal: s.controller.signal });
        const next = await this.driver.observe(s.target!, s.controller.signal);
        stability.compare(activeFrame, next);
        const previous = activeFrame; activeFrame = next; frame = activeFrame;
        previous.image.fill(0);
        validateFrame();
        const current = fingerprint();
        stable = seen.has(current);
        if (stable) break;
        seen.add(current);
      }
      if (!stable) throw new ComputerOperationError(stability.diagnostic('COMPUTER_UI_UNSTABLE', 6));
    }
    validateFrame();
    s.target = activeFrame.target;
    s.fullObservationSummary = activeFrame.fullSummary ?? activeFrame.summary;
    s.observation = { id: randomUUID(), sessionId: s.id, brokerEpoch: this.epoch, generation: s.generation,
      target: activeFrame.target, capturedAt: this.now(), imageWidth: activeFrame.imageWidth, imageHeight: activeFrame.imageHeight,
      summary: activeFrame.summary.slice(0, 24_000), focusedEditableRef: activeFrame.focusedEditableRef,
      stateDigest: activeFrame.stateDigest,
      ...(activeFrame.layoutDigest ? { layoutDigest: activeFrame.layoutDigest } : {}),
      ...(activeFrame.scaleFactor ? { scaleFactor: activeFrame.scaleFactor } : {}),
      ...(activeFrame.imageToWindow ? { imageToWindow: activeFrame.imageToWindow } : {}) };
    s.touchedAt = this.now();
    s.activity = { phase: 'ready', ...(afterAction ? { action: afterAction } : {}) };
    return { ...this.result(s), observation: s.observation, frame: { bytes: activeFrame.image, mimeType: activeFrame.mimeType } };
    } catch (error) {
      frame?.image.fill(0);
      s.errorCode ??= computerDiagnostic(error)?.errorCode ?? (error instanceof Error && /^COMPUTER_[A-Z_0-9]+$/.test(error.message) ? error.message : 'COMPUTER_OBSERVE_FAILED');
      await this.stop().catch(() => {
        log.warn({ sessionId: s.id, phase: 'cleanup' }, 'Computer driver cleanup failed after observation failure');
      });
      throw error;
    }
  }
  private async act(s: Session, raw: import('@xopcai/computer-control-contract').ActionEnvelope): Promise<BrokerResult> {
    if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
    const e = ActionEnvelopeSchema.parse(raw);
    if (e.sessionId !== s.id || e.brokerEpoch !== this.epoch || e.generation !== s.generation || e.grantId !== s.grantId || e.deadlineAt <= this.now()) throw new Error('COMPUTER_STALE_ACTION');
    const digest = createHash('sha256').update(JSON.stringify(e)).digest('hex');
    const previous = s.receipts.get(e.actionId);
    if (previous) {
      if (previous.digest !== digest) throw new Error('COMPUTER_ACTION_ID_REUSED');
      return { ...this.result(s), receipt: previous.receipt };
    }
    const observed = s.observation;
    if (!observed || e.observationId !== observed.id || this.now() - observed.capturedAt > 120_000) throw new Error('COMPUTER_STALE_OBSERVATION');
    if (s.actions + computerActionInputCount(e.action) > this.config.maxActionsPerSession) throw new Error('COMPUTER_ACTION_BUDGET');
    const inputs = computerActionInputs(e.action);
    const points = inputs.flatMap(action => action.kind === 'drag' ? [action.from, action.to]
      : 'point' in action && action.point ? [action.point] : []);
    if (points.some(point => point.x >= observed.imageWidth || point.y >= observed.imageHeight)) throw new Error('COMPUTER_COORDINATE_OUTSIDE_WINDOW');
    if (inputs.some(action => action.kind === 'typeText' && !action.point && !observed.focusedEditableRef)) throw new Error('COMPUTER_EDITABLE_TARGET_REQUIRED');
    this.driver.validateAction?.(e.action);
    const bindEditableFocus = this.driver.requiresStableEditableFocus?.()
      && inputs.some(action => action.kind === 'pressKeys' || action.kind === 'typeText' && !action.point);
    if (bindEditableFocus && !observed.focusedEditableRef) throw new Error('COMPUTER_EDITABLE_TARGET_REQUIRED');
    if (e.action.kind !== 'wait') {
      if (!s.pending) {
        s.pending = { envelope: e, digest }; s.status = 'pending_action';
        const decision = this.host.requestApproval({ kind: 'action', id: e.actionId, target: observed.target, action: e.action, observationSummary: s.fullObservationSummary }, s.controller.signal).then((approved) => {
          this.active(s);
          if (s.pending?.digest === digest) s.pending.approved = approved;
        }).catch(async error => {
          if (this.session !== s) return;
          s.errorCode ??= error instanceof Error && /^COMPUTER_[A-Z_0-9]+$/.test(error.message) ? error.message : 'COMPUTER_APP_NOT_AUTHORIZED';
          await this.stop();
        }).finally(() => this.host.onStateChange?.());
        s.pending.decision = decision;
        if (this.host.deferApproval) return this.result(s);
        await this.awaitDecision(s, decision);
        if (s.controller.signal.aborted) return this.result(s);
      }
      if (s.pending.digest !== digest) throw new Error('COMPUTER_DIFFERENT_ACTION_PENDING');
      if (s.pending.approved === undefined) return this.result(s);
      if (!s.pending.approved) { await this.stop(); return this.result(s); }
    }
    const precheckStarted = this.durationNow();
    let matched = false;
    let precheckSamples = 0;
    const stability = new ComputerStabilityTracker('pre_dispatch', e.action.kind);
    // HCU checks one fresh semantic layout. Legacy drivers resample transient pixel changes.
    const maxSamples = observed.layoutDigest ? 1 : 4;
    for (let sample = 0; sample < maxSamples; sample++) {
      precheckSamples++;
      if (sample) await delay(100, undefined, { signal: s.controller.signal });
      let current: DriverObservation;
      try { current = await this.driver.observe(s.target!, s.controller.signal); }
      catch (error) {
        s.errorCode ??= computerDiagnostic(error)?.errorCode ?? (error instanceof Error && /^COMPUTER_[A-Z_0-9]+$/.test(error.message) ? error.message : 'COMPUTER_OBSERVE_FAILED');
        await this.stop().catch(() => {}); throw error;
      }
      try {
        this.active(s);
        stability.compare(observed, current);
        if (e.deadlineAt <= this.now()) stability.deadline();
        const sameTarget = JSON.stringify(current.target) === JSON.stringify(observed.target);
        if (!sameTarget || e.deadlineAt <= this.now()) break;
        if (observed.layoutDigest ? current.layoutDigest !== observed.layoutDigest : current.stateDigest !== observed.stateDigest) continue;
        if (bindEditableFocus && current.focusedEditableRef !== observed.focusedEditableRef) continue;
        this.driver.validateAction?.(e.action);
        matched = true;
        break;
      } finally { current.image.fill(0); }
    }
    if (!matched) {
      s.pending = undefined; s.observation = undefined; s.status = 'ready';
      s.fullObservationSummary = undefined;
      return { ...this.result(s), errorCode: 'COMPUTER_OBSERVATION_CHANGED',
        diagnostic: stability.diagnostic('COMPUTER_OBSERVATION_CHANGED', precheckSamples) };
    }
    const nativeMs: ComputerNativeTiming = { precheckMs: Math.max(0, Math.round(this.durationNow() - precheckStarted)), inputMs: 0, postObserveMs: 0, precheckSamples };
    const grouped = e.action.kind === 'activateSequence' || e.action.kind === 'batch';
    const receipt: ComputerReceipt = { actionId: e.actionId,
      ...(grouped ? { inputCount: inputs.length, steps: inputs.map((_, index) => ({ index, dispatch: 'notStarted' as const })) } : {}),
      dispatch: 'started', outcome: 'unknown', verification: 'none' };
    s.receipts.set(e.actionId, { digest, receipt }); s.actions += computerActionInputCount(e.action); s.pending = undefined; s.status = 'running';
    s.activity = { phase: 'acting', action: e.action.kind };
    this.host.onStateChange?.();
    try {
      const inputStarted = this.durationNow();
      try {
        if (grouped) await this.driver.perform(s.target!, e.action, s.controller.signal, (index, dispatch) => {
          if (dispatch === 'started') {
            this.active(s);
            if (e.deadlineAt <= this.now()) throw new Error('COMPUTER_STALE_ACTION');
          }
          if (!receipt.steps?.[index]) throw new Error('COMPUTER_RECEIPT_MISMATCH');
          receipt.steps[index].dispatch = dispatch;
        });
        else await this.driver.perform(s.target!, e.action, s.controller.signal);
      }
      finally {
        nativeMs.inputMs = Math.max(0, Math.round(this.durationNow() - inputStarted));
        nativeMs.inputDetail = this.driver.getLastInputTiming?.();
      }
      this.active(s);
      receipt.dispatch = 'completed';
      for (const step of receipt.steps ?? []) step.dispatch = 'completed';
      s.status = 'ready';
      const observationStarted = this.durationNow();
      let after: BrokerResult;
      try { after = await this.observe(s, e.action.kind); }
      finally { nativeMs.postObserveMs = Math.max(0, Math.round(this.durationNow() - observationStarted)); }
      // A changed screenshot is observation evidence, not proof of business success.
      receipt.verification = after.observation ? 'visual' : 'none';
      return { ...after, receipt, nativeMs };
    } catch (error) {
      if (receipt.dispatch === 'started') {
        receipt.dispatch = error instanceof ComputerDriverNotDispatchedError
          && (receipt.steps ?? []).every(step => step.dispatch === 'notStarted') ? 'notStarted' : 'unknown';
      }
      const diagnostic = computerDiagnostic(error);
      receipt.errorCode = diagnostic?.errorCode ?? (error instanceof Error && /^COMPUTER_[A-Z_0-9]+$/.test(error.message)
        ? error.message : receipt.dispatch === 'completed' ? 'COMPUTER_POST_ACTION_OBSERVATION_FAILED' : 'COMPUTER_NATIVE_ACTION_FAILED');
      s.errorCode = receipt.errorCode;
      await this.stop().catch(() => {
        log.warn({ sessionId: s.id, actionId: e.actionId, phase: 'cleanup' }, 'Computer driver cleanup failed after session revocation');
      });
      return { ...this.result(s), receipt, nativeMs, ...(diagnostic ? { diagnostic } : {}) };
    }
  }
  stop(errorCode?: 'COMPUTER_LOCAL_UI_REQUIRED', retainDriver = false): Promise<void> {
    const takeover = this.takeover;
    takeover?.controller.abort();
    this.discovery?.controller.abort();
    const s = this.session;
    if (s && s.status !== 'stopped') {
      s.errorCode ??= errorCode;
      s.generation++; s.status = 'stopped'; s.pending = undefined; s.observation = undefined;
      s.controller.abort();
    }
    if (!this.stopping) this.stopping = (!takeover && retainDriver && this.driver.idle ? this.driver.idle() : this.driver.stop())
      .finally(() => {
        if (takeover && !takeover.agentReleased && this.takeover === takeover) this.takeover = undefined;
        this.stopping = undefined;
        this.host.onStateChange?.();
      });
    return this.stopping;
  }
  async cancel(command: ComputerCommand): Promise<void> {
    if (command.sessionId === this.takeover?.sessionId && this.session?.status === 'stopped') return;
    if ((this.session?.id === command.sessionId && this.session.owner === command.owner)
      || (this.discovery?.id === command.sessionId && this.discovery.owner === command.owner)) await this.stop();
  }
  async revokeUnauthorizedApps(allows: (appId: string) => Promise<boolean>): Promise<void> {
    const s = this.session;
    if (!s || (s.status === 'stopped' && !this.takeover)) return;
    const appIds = new Set([s.appId, ...[...s.targets.values()].map(target => target.appId)]);
    if (s.pendingAppId) appIds.add(s.pendingAppId);
    const allowed = await Promise.all([...appIds].map(allows));
    if (this.session === s && allowed.includes(false)) await this.stop();
  }
  snapshot(): { status: Status | 'idle'; errorCode?: string; appId?: string; preparation?: { startedAt: number }; dispatch?: ComputerReceipt['dispatch'] } {
    const preparation = this.session?.status === 'pending_authorization' ? this.driver.getPreparationState?.() : undefined;
    return this.session ? { status: this.session.status, errorCode: this.session.errorCode, appId: this.session.appId,
      dispatch: [...this.session.receipts.values()].at(-1)?.receipt.dispatch ?? 'notStarted',
      ...(preparation ? { preparation } : {}) } : { status: 'idle' };
  }
  previewAuthority(): ComputerPreviewAuthority | undefined {
    const s = this.session;
    if (!s || s.status === 'stopped' || s.controller.signal.aborted || this.expired(s) || !this.host.isVisible()) return;
    return { conversationId: s.owner, ...('runId' in s.model ? { runId: s.model.runId } : {}),
      computerSessionId: s.id, brokerEpoch: this.epoch, appName: this.apps.get(s.appRef)?.name ?? s.appId,
      status: s.status, activity: s.activity ? { ...s.activity } : undefined, target: s.target ? { ...s.target } : undefined, signal: s.controller.signal };
  }

  /** The caller must authorize the human operator first and stop forwarding input before releasing. */
  async reserveTakeover(authority: ComputerPreviewAuthority, signal?: AbortSignal): Promise<ComputerTakeoverReservation> {
    const quiesceDeadline = this.now() + 5_000;
    while ((this.busy || this.stopping) && !this.takeover && this.session?.id === authority.computerSessionId
      && this.session.status === 'ready' && !this.session.controller.signal.aborted && !signal?.aborted
      && this.now() < quiesceDeadline) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    signal?.throwIfAborted();
    const s = this.session;
    const target = s?.target;
    if (!s || !target || !authority.target || s.id !== authority.computerSessionId || s.owner !== authority.conversationId
      || authority.brokerEpoch !== this.epoch || s.controller.signal !== authority.signal
      || target.windowId !== authority.target.windowId || target.processIdentity !== authority.target.processIdentity
      || target.appId !== authority.target.appId || s.mode !== 'control') throw new Error('COMPUTER_TAKEOVER_TARGET_CHANGED');
    if (this.takeover || this.busy || this.stopping || s.status !== 'ready') throw new Error('COMPUTER_BUSY');
    this.active(s);
    if ([...s.receipts.values()].some(({ receipt }) => receipt.dispatch === 'unknown' || receipt.dispatch === 'started')) {
      throw new Error('COMPUTER_TAKEOVER_RELEASE_UNCONFIRMED');
    }
    const targetReference = randomUUID();
    const stopped = this.stop();
    const reservation = { sessionId: s.id, controller: new AbortController(), agentReleased: false };
    this.takeover = reservation;
    try {
      await stopped;
    } catch (error) {
      if (this.takeover === reservation) this.takeover = undefined;
      throw error;
    }
    s.touchedAt = this.now();
    reservation.agentReleased = true;
    if (!this.host.isVisible() || this.expired(s)) reservation.controller.abort();
    if (reservation.controller.signal.aborted && this.takeover === reservation) this.takeover = undefined;
    reservation.controller.signal.throwIfAborted();
    const liveTarget = { ...target };
    return {
      target: liveTarget,
      targetReference,
      signal: reservation.controller.signal,
      validateTarget: async () => {
        this.assertTakeoverTarget(reservation, s);
        const validate = this.driver.validateTakeoverWindow ?? this.driver.validatePreviewTarget;
        if (!validate) throw new Error('COMPUTER_PREVIEW_UNSUPPORTED');
        await validate.call(this.driver, liveTarget, reservation.controller.signal);
        this.assertTakeoverTarget(reservation, s);
      },
      release: async (returnToAgent = false) => {
        if (this.takeover !== reservation) return;
        if (returnToAgent) this.assertTakeoverTarget(reservation, s);
        try {
          await this.stop();
          if (this.takeover !== reservation) return;
          if (returnToAgent) this.returnedTargets.set(targetReference, {
            owner: s.owner, target: { ...liveTarget }, name: authority.appName, expiresAt: this.now() + 300_000,
          });
        } finally {
          if (this.takeover === reservation) this.takeover = undefined;
        }
      },
    };
  }

  private assertTakeoverTarget(reservation: NonNullable<ComputerBroker['takeover']>, session: Session): void {
    if (this.takeover !== reservation || reservation.controller.signal.aborted || !this.host.isVisible()
      || this.expired(session)) throw new Error('COMPUTER_TAKEOVER_TARGET_CHANGED');
  }
  async validatePreview(authority: ComputerPreviewAuthority): Promise<void> {
    const current = this.previewAuthority();
    if (!current?.target || !authority.target || current.computerSessionId !== authority.computerSessionId
      || current.brokerEpoch !== authority.brokerEpoch || current.target.windowId !== authority.target.windowId
      || current.target.processIdentity !== authority.target.processIdentity || current.target.appId !== authority.target.appId) {
      throw new Error('COMPUTER_PREVIEW_REVOKED');
    }
    if (!this.driver.validatePreviewTarget) throw new Error('COMPUTER_PREVIEW_UNSUPPORTED');
    await this.driver.validatePreviewTarget(current.target, current.signal);
    current.signal.throwIfAborted();
    if (this.previewAuthority()?.computerSessionId !== current.computerSessionId) throw new Error('COMPUTER_PREVIEW_REVOKED');
  }
  async focusConversation(conversationId: string): Promise<void> {
    if (this.busy || this.discovery || this.stopping) throw new Error('COMPUTER_BUSY');
    const s = this.session;
    if (!s || s.owner !== conversationId || s.status !== 'ready' || !s.target) throw new Error('COMPUTER_PREVIEW_REVOKED');
    this.active(s);
    if (!this.driver.focusTarget) throw new Error('COMPUTER_PREVIEW_UNSUPPORTED');
    this.busy = true;
    try { await this.driver.focusTarget(s.target, s.controller.signal); this.active(s); }
    finally { this.busy = false; }
  }
  async dispose(): Promise<void> { clearInterval(this.timer); await this.stop(); }
}
