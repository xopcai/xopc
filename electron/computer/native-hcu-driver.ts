import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { createInterface, type Interface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  computerActionInputs,
  type ComputerAction,
  type ComputerAxBatchStep,
  type ComputerAxQuery,
  type ComputerBounds,
  type ComputerDeliveryMode,
  type ComputerInputTiming,
  type ComputerOcrBlock,
  type ComputerPrimitiveAction,
  type ComputerTarget,
} from '@xopcai/computer-control-contract';
import { ComputerDriverNotDispatchedError, type ComputerDriver, type DriverObservation } from '../../src/computer/broker.js';
import { ComputerTargetError } from '../../src/computer/errors.js';
import { normalizeComputerKeys } from '../../src/computer/keyboard.js';
import { ComputerInputTimer } from '../../src/computer/native-timing.js';
import { createLogger } from '../../src/utils/logger.js';

const log = createLogger('NativeHcuDriver');
const hash = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex');
const windowsBackgroundEditingKeys = new Set(['home', 'end', 'left', 'right', 'up', 'down', 'pageup', 'pagedown', 'delete', 'backspace']);

const GuiBatchOutcomeSchema = z.object({
  ok: z.boolean(),
  errorCode: z.string().optional(),
});
const GuiBatchResponseSchema = GuiBatchOutcomeSchema.extend({
  steps: z.array(z.object({
    index: z.number().int().nonnegative(),
    dispatch: z.enum(['notStarted', 'started', 'completed', 'unknown']),
  })),
  window: z.object({
    bounds: z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
  }).nullable().optional(),
});

function guiBatchDidNotDispatch(response: z.infer<typeof GuiBatchResponseSchema>, expectedSteps: number): boolean {
  return response.steps.length === expectedSteps
    && response.steps.every((step, index) => step.index === index && step.dispatch === 'notStarted');
}

const RpcResponseSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.number(), z.string(), z.null()]),
  result: z.unknown().optional(),
  error: z.object({
    code: z.number(),
    message: z.string(),
    data: z.object({ errorCode: z.string().optional() }).optional(),
  }).optional(),
});

const WindowEntrySchema = z.object({
  windowId: z.string(),
  pid: z.number().int().positive(),
  appId: z.string(),
  processIdentity: z.string(),
  title: z.string(),
  bounds: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
  isOnScreen: z.boolean(),
  onCurrentSpace: z.boolean(),
  layer: z.number().int(),
  isChildSurface: z.boolean().optional(),
  parentWindowId: z.string().optional(),
});

function matchesTakeoverWindow(window: z.infer<typeof WindowEntrySchema>, target: ComputerTarget): boolean {
  return window.pid === target.pid && window.appId === target.appId && window.processIdentity === target.processIdentity
    && window.windowId === target.windowId && window.isOnScreen && window.onCurrentSpace && !window.isChildSurface;
}

const AxSnapshotSchema = z.object({
  window: WindowEntrySchema,
  elements: z.array(z.record(z.string(), z.unknown())),
  elementsComplete: z.boolean(),
  truncated: z.boolean(),
  truncationReason: z.string().nullable().optional(),
  text: z.string(),
  treeDigest: z.string(),
  layoutDigest: z.string().optional(),
  capturedAtMs: z.number(),
});

const CaptureFrameSchema = z.object({
  window: WindowEntrySchema,
  imageBase64: z.string(),
  mimeType: z.enum(['image/png', 'image/jpeg']),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  scaleFactor: z.number().positive(),
  imageToWindow: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
  region: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }).optional(),
  sha256: z.string(),
  capturedAtMs: z.number(),
});

function serializeObservation(platform: NodeJS.Platform, snapshot: z.infer<typeof AxSnapshotSchema> | undefined, elements: Array<Record<string, unknown>>) {
  const context = {
    platform,
    truncated: snapshot?.truncated ?? true,
    elementsComplete: snapshot?.elementsComplete ?? false,
    text: snapshot?.text ?? '',
  };
  const fullSummary = JSON.stringify({ ...context, elements });
  if (fullSummary.length <= 24_000) return { summary: fullSummary, fullSummary };
  const bounded = { ...context, text: context.text.slice(0, 2_000), truncated: true, elementsComplete: false };
  const budget = 24_000 - JSON.stringify({ ...bounded, elements: [] }).length;
  const retained: Array<Record<string, unknown>> = [];
  let used = 0;
  for (const element of elements) {
    const encoded = JSON.stringify(element);
    const cost = encoded.length + (retained.length > 0 ? 1 : 0);
    if (used + cost > budget) break;
    retained.push(element);
    used += cost;
  }
  return { summary: JSON.stringify({ ...bounded, elements: retained }), fullSummary };
}

export interface HcuAxBatchResponse {
  ok: boolean;
  steps: Array<{ index: number; dispatch: 'notStarted' | 'started' | 'completed' | 'unknown'; errorCode?: string }>;
  diff?: Record<string, unknown>;
  after?: z.infer<typeof AxSnapshotSchema>;
  errorCode?: string;
}

export interface HcuDriverCapabilities {
  protocolVersion: string;
  capabilities: string[];
}

/**
 * Self-owned private Rust HCU driver client communicating over stdio JSON-RPC 2.0.
 * Zero third-party daemon dependencies; host-pinned; deterministic process reaping on stop.
 */
export class NativeHcuDriver implements ComputerDriver {
  private child?: ChildProcessWithoutNullStreams;
  private rl?: Interface;
  private nextId = 1;
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  private starting?: Promise<void>;
  private stopping?: Promise<void>;
  private generation = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private lastInputTiming?: ComputerInputTiming;
  private lastMetadata?: HcuDriverCapabilities;
  private allowedAppIds = new Set<string>();
  private deliveryMode: ComputerDeliveryMode = 'background';
  private lastWindowBounds?: { x: number; y: number; width: number; height: number };
  private lastTarget?: ComputerTarget;
  private lastImageSize?: { width: number; height: number };
  private lastLayoutDigest?: string;
  private lastFrameDigest?: string;
  private windowsInputObservation?: { writableRefs: ReadonlySet<string>; focusedRef?: string };
  private readonly referenceSalt = randomUUID();

  constructor(
    private readonly binaryPath: string,
    private readonly hostBundleId: string,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly checkHostPermissions = true,
  ) {}

  getCapabilities(): HcuDriverCapabilities | undefined {
    return this.lastMetadata;
  }

  getLastInputTiming(): ComputerInputTiming | undefined {
    return this.lastInputTiming;
  }

  async warmup(): Promise<void> {
    await this.ensureStarted();
  }

  private async ensureStarted(): Promise<void> {
    clearTimeout(this.idleTimer);
    if (this.stopping) throw new Error('COMPUTER_DRIVER_STOPPING');
    if (this.starting) return this.starting;
    if (this.child && !this.child.killed) return;
    const gen = this.generation;
    this.starting = this.spawnDriver(gen).finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async spawnDriver(expectedGen: number): Promise<void> {
    await access(this.binaryPath).catch(() => {
      throw new Error('COMPUTER_DRIVER_SETUP_BINARY_FAILED');
    });
    if (this.generation !== expectedGen) throw new Error('COMPUTER_DRIVER_STOPPED');
    const child = spawn(this.binaryPath, ['--host-bundle-id', this.hostBundleId], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl = rl;
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = RpcResponseSchema.parse(JSON.parse(trimmed));
        const id = typeof parsed.id === 'number' ? parsed.id : undefined;
        if (id === undefined) return;
        const entry = this.pending.get(id);
        if (!entry) return;
        this.pending.delete(id);
        if (parsed.error) {
          const code = parsed.error.data?.errorCode ?? 'COMPUTER_DRIVER_RPC_FAILED';
          entry.reject(new Error(code));
        } else {
          entry.resolve(parsed.result);
        }
      } catch (err) {
        log.warn({ err }, 'Malformed JSON-RPC line from NativeHcuDriver');
      }
    });
    const onOffline = () => {
      if (this.child !== child) return;
      for (const [, entry] of this.pending) {
        entry.reject(new Error('COMPUTER_DRIVER_OFFLINE'));
      }
      this.pending.clear();
      this.child = undefined;
    };
    child.once('exit', onOffline);
    child.once('error', onOffline);

    const meta = z.object({
      protocolVersion: z.string(),
      hostBundleId: z.string(),
      embedded: z.literal(true),
      capabilities: z.array(z.string()),
    }).parse(await this.rpc('metadata', {}));
    if (meta.hostBundleId !== this.hostBundleId) {
      await this.stop();
      throw new Error('COMPUTER_DRIVER_HOST_IDENTITY_MISMATCH');
    }
    this.lastMetadata = { protocolVersion: meta.protocolVersion, capabilities: meta.capabilities };

    if (this.checkHostPermissions) {
      const perms = z.object({
        accessibility: z.boolean(),
        screenRecording: z.boolean(),
        uia: z.boolean(),
        atSpi: z.boolean(),
      }).parse(await this.rpc('check_permissions', {}));
      const ok = this.platform === 'darwin'
        ? perms.accessibility && perms.screenRecording
        : this.platform === 'win32'
          ? perms.uia
          : perms.atSpi;
      if (!ok) {
        await this.stop();
        throw new Error('COMPUTER_OS_PERMISSION_REQUIRED');
      }
    }
  }

  private async rpc(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    const child = this.child;
    if (!child || child.killed || !child.stdin.writable) throw new Error('COMPUTER_DRIVER_OFFLINE');
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        if (this.pending.delete(id)) {
          reject(signal?.reason instanceof Error ? signal.reason : new Error('COMPUTER_OPERATION_ABORTED'));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        },
        reject: (err) => {
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      });
      child.stdin.write(payload, (err) => {
        if (err && this.pending.delete(id)) {
          signal?.removeEventListener('abort', onAbort);
          reject(new Error('COMPUTER_DRIVER_OFFLINE'));
        }
      });
    });
  }

  async syncScope(allowedAppIds: string[], deliveryMode: ComputerDeliveryMode): Promise<void> {
    await this.ensureStarted();
    await this.rpc('set_scope', {
      allowedAppIds,
      allowAllApps: false,
      allowChildSurfaces: true,
      deliveryMode: deliveryMode === 'managed_foreground' ? 'managedForeground' : 'background',
    });
    this.allowedAppIds = new Set(allowedAppIds);
    this.deliveryMode = deliveryMode;
  }

  async setDeliveryMode(deliveryMode: ComputerDeliveryMode, signal?: AbortSignal): Promise<void> {
    await this.ensureStarted();
    await this.rpc('set_scope', {
      allowedAppIds: [...this.allowedAppIds],
      allowAllApps: false,
      allowChildSurfaces: true,
      deliveryMode: deliveryMode === 'managed_foreground' ? 'managedForeground' : 'background',
    }, signal);
    this.deliveryMode = deliveryMode;
  }

  async discover(query: string, signal: AbortSignal): Promise<Array<{ appId: string; name: string; running: boolean }>> {
    await this.ensureStarted();
    const raw = z.object({
      apps: z.array(z.object({ appId: z.string(), name: z.string(), running: z.boolean() })),
    }).parse(await this.rpc('list_apps', { query, runningOnly: false }, signal));
    return raw.apps;
  }

  async resolveTarget(
    appId: string,
    signal: AbortSignal,
    options: { prepare: boolean; windowRef?: string },
  ): Promise<ComputerTarget> {
    this.windowsInputObservation = undefined;
    await this.ensureStarted();
    await this.syncScope([...new Set([...this.allowedAppIds, appId])], this.deliveryMode);

    let apps = z.object({
      apps: z.array(z.object({ appId: z.string(), name: z.string(), pid: z.number().int().positive(), running: z.boolean() })),
    }).parse(await this.rpc('list_apps', { query: '', runningOnly: true }, signal)).apps;

    let match = apps.find((a) => a.appId === appId);
    if (!match && options.prepare) {
      await this.rpc('prepare_app', { appId }, signal);
      for (let attempt = 0; attempt < 25; attempt++) {
        signal.throwIfAborted();
        await delay(150, undefined, { signal });
        apps = z.object({
          apps: z.array(z.object({ appId: z.string(), name: z.string(), pid: z.number().int().positive(), running: z.boolean() })),
        }).parse(await this.rpc('list_apps', { query: '', runningOnly: true }, signal)).apps;
        match = apps.find((a) => a.appId === appId);
        if (match) break;
      }
    }
    if (!match) throw new Error('COMPUTER_APP_NOT_RUNNING');

    const rawWindows = z.object({ windows: z.array(WindowEntrySchema) }).parse(
      await this.rpc('list_windows', { pid: match.pid, includeChildSurfaces: true }, signal),
    ).windows;

    const refOf = (w: z.infer<typeof WindowEntrySchema>) =>
      hash(`${this.referenceSalt}:${w.processIdentity}:${w.windowId}`).slice(0, 24);
    const candidates = rawWindows.map((w) => ({
      windowRef: refOf(w),
      title: w.title || appId,
      visible: w.isOnScreen,
    }));

    let chosen = options.windowRef
      ? rawWindows.find((w) => refOf(w) === options.windowRef)
      : rawWindows.filter((w) => w.isOnScreen && !w.isChildSurface).length === 1
        ? rawWindows.find((w) => w.isOnScreen && !w.isChildSurface)
        : rawWindows.length === 1
          ? rawWindows[0]
          : undefined;

    if (options.windowRef && !chosen) throw new ComputerTargetError('COMPUTER_WINDOW_CHANGED', candidates);
    if (!chosen && rawWindows.length > 1) throw new ComputerTargetError('COMPUTER_WINDOW_AMBIGUOUS', candidates);
    if (!chosen) throw new ComputerTargetError('COMPUTER_WINDOW_REQUIRED', candidates);

    if (!chosen.isOnScreen && options.prepare) {
      await this.rpc('focus_window', { pid: chosen.pid, windowId: chosen.windowId, processIdentity: chosen.processIdentity }, signal);
      await delay(150, undefined, { signal });
      const refreshed = z.object({ windows: z.array(WindowEntrySchema) }).parse(
        await this.rpc('list_windows', { pid: match.pid, includeChildSurfaces: true }, signal),
      ).windows.find((w) => w.windowId === chosen!.windowId);
      if (refreshed) chosen = refreshed;
    }
    if (!chosen.isOnScreen) {
      throw new ComputerTargetError(
        chosen.onCurrentSpace ? 'COMPUTER_WINDOW_HIDDEN' : 'COMPUTER_WINDOW_OTHER_SPACE',
        candidates,
      );
    }

    this.lastWindowBounds = chosen.bounds;
    const target: ComputerTarget = {
      appId: chosen.appId,
      pid: chosen.pid,
      processIdentity: chosen.processIdentity,
      windowId: chosen.windowId,
      width: Math.round(chosen.bounds.width),
      height: Math.round(chosen.bounds.height),
      geometryRevision: hash(JSON.stringify(chosen.bounds)),
    };
    this.lastTarget = target;
    return target;
  }

  async observe(target: ComputerTarget, signal: AbortSignal): Promise<DriverObservation> {
    this.windowsInputObservation = undefined;
    await this.ensureStarted();
    const [ax, frameRaw] = await Promise.all([
      this.inspectAx(target, signal).catch(() => undefined),
      this.rpc('gui_screenshot', {
        pid: target.pid,
        windowId: target.windowId,
        processIdentity: target.processIdentity,
        maxDimension: 1920,
      }, signal),
    ]);

    const frame = CaptureFrameSchema.parse(frameRaw);
    const image = Buffer.from(frame.imageBase64, 'base64');
    this.lastWindowBounds = frame.window.bounds;
    this.lastImageSize = { width: frame.width, height: frame.height };

    let focusedEditableRef: string | undefined;
    if (this.platform === 'win32') {
      if (ax && [ax.window, frame.window].every(window => window.pid === target.pid && window.appId === target.appId
        && window.windowId === target.windowId && window.processIdentity === target.processIdentity)) {
        const writable = ax.elements.filter((element): element is typeof element & { ref: string } =>
          typeof element.ref === 'string' && element.ref.length > 0 && element.inputAllowed === true
          && element.password === false && element.readOnly === false && element.enabled === true
          && Array.isArray(element.semanticActions) && element.semanticActions.includes('setValue'));
        const focused = writable.filter(element => element.focused === true);
        focusedEditableRef = focused.length === 1 ? focused[0].ref : undefined;
        this.windowsInputObservation = { writableRefs: new Set(writable.map(element => element.ref)), focusedRef: focusedEditableRef };
      }
    } else {
      const focus = ax?.elements.find(element => element.focused === true && element.inputAllowed === true)?.ref;
      focusedEditableRef = typeof focus === 'string' ? focus : undefined;
    }
    const [sx, , , sy, tx, ty] = frame.imageToWindow;
    const elements = (ax?.elements ?? []).map(element => {
      const bounds = WindowEntrySchema.shape.bounds.safeParse(element.bounds);
      if (!bounds.success || sx <= 0 || sy <= 0) return element;
      const { x, y, width, height } = bounds.data;
      return { ...element, bounds: { x: (x - tx) / sx, y: (y - ty) / sy, width: width / sx, height: height / sy } };
    });
    const { summary, fullSummary } = serializeObservation(this.platform, ax, elements);

    const updatedTarget: ComputerTarget = {
      appId: frame.window.appId,
      pid: frame.window.pid,
      processIdentity: frame.window.processIdentity,
      windowId: frame.window.windowId,
      width: Math.round(frame.window.bounds.width),
      height: Math.round(frame.window.bounds.height),
      geometryRevision: hash(JSON.stringify(frame.window.bounds)),
    };
    this.lastTarget = updatedTarget;

    // Separate layout/semantic digest from raw pixel hash so animated UIs do not false-fail.
    this.lastLayoutDigest = ax?.layoutDigest;
    this.lastFrameDigest = !ax?.layoutDigest || ax.truncated ||
      !ax.elements.some(element => Array.isArray(element.semanticActions) && element.semanticActions.length > 0)
      ? frame.sha256 : undefined;
    const layoutDigest = hash(JSON.stringify({
      target: updatedTarget,
      semantic: this.lastLayoutDigest,
      frame: this.lastFrameDigest,
      width: frame.width,
      height: frame.height,
    }));

    return {
      target: updatedTarget,
      summary,
      fullSummary,
      ...(focusedEditableRef ? { focusedEditableRef } : {}),
      stateDigest: hash(JSON.stringify([layoutDigest, ax?.treeDigest])),
      layoutDigest,
      scaleFactor: frame.scaleFactor,
      imageToWindow: frame.imageToWindow,
      image,
      mimeType: frame.mimeType,
      imageWidth: frame.width,
      imageHeight: frame.height,
    };
  }

  private async inspectAx(target: ComputerTarget, signal: AbortSignal) {
    await this.ensureStarted();
    return AxSnapshotSchema.parse(await this.rpc('ax_inspect', {
      pid: target.pid, windowId: target.windowId, processIdentity: target.processIdentity,
      maxElements: 2048, maxDepth: 24, includeOffscreen: true,
    }, signal));
  }

  async inspectAxActionContext(target: ComputerTarget, signal: AbortSignal) {
    const snapshot = await this.inspectAx(target, signal);
    if (!snapshot.layoutDigest) throw new Error('COMPUTER_DRIVER_CAPABILITY_UNSUPPORTED');
    return { layoutDigest: snapshot.layoutDigest, summary: serializeObservation(this.platform, snapshot, snapshot.elements).fullSummary };
  }

  async axQuery(target: ComputerTarget, query: ComputerAxQuery, signal: AbortSignal) {
    await this.ensureStarted();
    const { ref, ...filters } = query;
    return z.object({
      elementsComplete: z.boolean(),
      elements: z.array(z.record(z.string(), z.unknown())),
    }).parse(await this.rpc('ax_query', {
      pid: target.pid,
      windowId: target.windowId,
      processIdentity: target.processIdentity,
      ...filters,
      refId: ref,
    }, signal));
  }

  async axBatch(target: ComputerTarget, steps: ComputerAxBatchStep[], signal: AbortSignal, expectedLayoutDigest?: string): Promise<HcuAxBatchResponse> {
    await this.ensureStarted();
    const raw = await this.rpc('ax_batch', {
      pid: target.pid,
      windowId: target.windowId,
      processIdentity: target.processIdentity,
      expectedLayoutDigest,
      steps,
    }, signal);
    return z.object({
      ok: z.boolean(),
      steps: z.array(z.object({
        index: z.number().int().nonnegative(),
        dispatch: z.enum(['notStarted', 'started', 'completed', 'unknown']),
        errorCode: z.string().optional(),
      })),
      diff: z.record(z.string(), z.unknown()).optional(),
      after: AxSnapshotSchema.optional(),
      errorCode: z.string().optional(),
    }).parse(raw);
  }

  async guiZoom(target: ComputerTarget, region: ComputerBounds, signal: AbortSignal) {
    await this.ensureStarted();
    const frame = CaptureFrameSchema.parse(await this.rpc('gui_zoom', {
      pid: target.pid,
      windowId: target.windowId,
      processIdentity: target.processIdentity,
      region,
    }, signal));
    return {
      bytes: Buffer.from(frame.imageBase64, 'base64'),
      mimeType: frame.mimeType,
      width: frame.width,
      height: frame.height,
      scaleFactor: frame.scaleFactor,
      imageToWindow: frame.imageToWindow,
      region: frame.region ?? region,
    };
  }

  async ocrRead(target: ComputerTarget, region: ComputerBounds | undefined, signal: AbortSignal): Promise<ComputerOcrBlock[]> {
    await this.ensureStarted();
    return z.object({
      blocks: z.array(z.object({
        text: z.string(),
        bounds: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
        confidence: z.number(),
      })),
    }).parse(await this.rpc('ocr_read', {
      pid: target.pid,
      windowId: target.windowId,
      processIdentity: target.processIdentity,
      ...(region ? { region } : {}),
    }, signal)).blocks;
  }

  requiresStableEditableFocus(): boolean {
    return this.platform === 'win32' && this.deliveryMode === 'background';
  }

  validateAction(action: ComputerAction): void {
    const windowsBackground = this.requiresStableEditableFocus();
    for (const input of computerActionInputs(action)) {
      if (this.platform === 'win32' && input.kind === 'setValue' && !this.windowsInputObservation?.writableRefs.has(input.ref)) {
        throw new Error('COMPUTER_EDITABLE_TARGET_REQUIRED');
      }
      if (input.kind === 'pressKeys') {
        const keys = normalizeComputerKeys(input.keys, this.platform);
        if (windowsBackground && (keys.length !== 1 || !windowsBackgroundEditingKeys.has(keys[0]))) {
          throw new Error('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
        }
      }
      if (windowsBackground && (input.kind === 'hover' || input.kind === 'drag' || input.kind === 'scroll'
        || input.kind === 'click' && (input.button !== 'left' || input.count !== 1 || input.modifiers?.length))) {
        throw new Error('COMPUTER_BACKGROUND_INPUT_UNSUPPORTED');
      }
      if (input.kind === 'drag' && input.from.x === input.to.x && input.from.y === input.to.y) {
        throw new Error('COMPUTER_DRAG_REQUIRES_MOVEMENT');
      }
    }
  }

  private toWindowPoint(point: { x: number; y: number }, target: ComputerTarget) {
    const img = this.lastImageSize;
    if (!img) return point;
    return {
      x: (point.x * target.width) / img.width,
      y: (point.y * target.height) / img.height,
    };
  }

  async perform(
    target: ComputerTarget,
    action: ComputerAction,
    signal: AbortSignal,
    onProgress?: (index: number, dispatch: 'notStarted' | 'started' | 'completed' | 'unknown') => void,
  ): Promise<void> {
    await this.ensureStarted();
    const timer = new ComputerInputTimer(false);
    this.lastInputTiming = undefined;
    let completed = false;
    try {
      const inputs = computerActionInputs(action);
      if (this.lastTarget?.processIdentity !== target.processIdentity || this.lastTarget?.windowId !== target.windowId) {
        throw new Error('COMPUTER_STALE_OBSERVATION');
      }
      const expectedLayoutDigest = this.lastLayoutDigest;
      const expectedFrameDigest = this.lastFrameDigest;
      const isPureAx = inputs.every((i) =>
        ['activate', 'showMenu', 'setValue', 'toggle', 'expand', 'focus', 'selectOption'].includes(i.kind),
      );
      if (isPureAx) {
        const axSteps: ComputerAxBatchStep[] = inputs.map((i) => i as ComputerAxBatchStep);
        for (let idx = 0; idx < axSteps.length; idx++) onProgress?.(idx, 'started');
        const res = await timer.measure('sdkCallMs', () => this.axBatch(target, axSteps, signal, expectedLayoutDigest));
        for (const step of res.steps) onProgress?.(step.index, step.dispatch);
        if (!res.ok) throw new Error(res.errorCode ?? 'COMPUTER_SEMANTIC_ACTION_UNCONFIRMED');
        completed = true;
        return;
      }

      const bounds = this.lastWindowBounds ?? { x: 0, y: 0, width: target.width, height: target.height };
      const expectedFocusedRef = this.requiresStableEditableFocus() ? this.windowsInputObservation?.focusedRef : undefined;
      const focusBinding = expectedFocusedRef === undefined ? {} : { expectedFocusedRef };
      const toGui = (item: ComputerPrimitiveAction) => {
        switch (item.kind) {
          case 'click': return { kind: 'click', point: this.toWindowPoint(item.point, target), button: item.button, count: item.count, modifiers: item.modifiers ?? [] };
          case 'hover': return { kind: 'hover', point: this.toWindowPoint(item.point, target) };
          case 'drag': return { kind: 'drag', from: this.toWindowPoint(item.from, target), to: this.toWindowPoint(item.to, target), durationMs: 350 };
          case 'scroll': return { kind: 'scroll', point: this.toWindowPoint(item.point, target), deltaX: item.deltaX, deltaY: item.deltaY };
          case 'pressKeys': return { kind: 'pressKeys', keys: normalizeComputerKeys(item.keys, this.platform), ...focusBinding };
          case 'typeText': return { kind: 'typeText', text: item.text, ...(item.point ? { point: this.toWindowPoint(item.point, target) } : focusBinding) };
          case 'wait': return { kind: 'wait', durationMs: item.durationMs };
          default: return undefined;
        }
      };

      const isPureGui = inputs.every((i) => toGui(i) !== undefined);
      if (isPureGui) {
        for (let idx = 0; idx < inputs.length; idx++) onProgress?.(idx, 'started');
        const raw = await timer.measure('sdkCallMs', () => this.rpc('gui_batch', {
          pid: target.pid,
          windowId: target.windowId,
          processIdentity: target.processIdentity,
          expectedBounds: bounds,
          expectedLayoutDigest,
          expectedFrameDigest,
          actions: inputs.map((i) => toGui(i)!),
        }, signal));
        const res = GuiBatchResponseSchema.parse(raw);
        for (const step of res.steps) onProgress?.(step.index, step.dispatch);
        if (!res.ok) {
          const code = res.errorCode ?? 'COMPUTER_NATIVE_ACTION_FAILED';
          if (guiBatchDidNotDispatch(res, inputs.length)) throw new ComputerDriverNotDispatchedError(code);
          throw new Error(code);
        }
        completed = true;
        return;
      }

      // Mixed AX + GUI sequence: execute strictly in order with per-step progress.
      for (const [idx, item] of inputs.entries()) {
        signal.throwIfAborted();
        onProgress?.(idx, 'started');
        let failureDispatch: 'notStarted' | 'unknown' = 'unknown';
        try {
          const gui = toGui(item);
          if (gui) {
            const raw = await this.rpc('gui_batch', {
              pid: target.pid,
              windowId: target.windowId,
              processIdentity: target.processIdentity,
              expectedBounds: this.lastWindowBounds ?? bounds,
              expectedLayoutDigest,
              expectedFrameDigest,
              actions: [gui],
            }, signal);
            const res = GuiBatchOutcomeSchema.parse(raw);
            if (!res.ok) {
              const code = res.errorCode ?? 'COMPUTER_NATIVE_ACTION_FAILED';
              const receipt = GuiBatchResponseSchema.safeParse(raw);
              if (receipt.success && guiBatchDidNotDispatch(receipt.data, 1)) {
                failureDispatch = 'notStarted';
                if (idx === 0) throw new ComputerDriverNotDispatchedError(code);
              }
              throw new Error(code);
            }
          } else {
            const res = await this.axBatch(target, [item as ComputerAxBatchStep], signal, expectedLayoutDigest);
            if (!res.ok) throw new Error(res.errorCode ?? 'COMPUTER_SEMANTIC_ACTION_UNCONFIRMED');
          }
          onProgress?.(idx, 'completed');
        } catch (err) {
          onProgress?.(idx, failureDispatch);
          throw err;
        }
      }
      completed = true;
    } finally {
      this.lastInputTiming = timer.finish(completed);
    }
  }

  async focusTarget(target: ComputerTarget, signal: AbortSignal): Promise<void> {
    await this.ensureStarted();
    await this.rpc('focus_window', { pid: target.pid, windowId: target.windowId, processIdentity: target.processIdentity }, signal);
  }

  async validatePreviewTarget(target: ComputerTarget, signal: AbortSignal): Promise<void> {
    await this.ensureStarted();
    const raw = z.object({ windows: z.array(WindowEntrySchema) }).parse(
      await this.rpc('list_windows', { pid: target.pid, includeChildSurfaces: true }, signal),
    );
    const found = raw.windows.find((w) => w.windowId === target.windowId && w.processIdentity === target.processIdentity);
    if (!found) throw new Error('COMPUTER_WINDOW_CHANGED');
  }

  async prepareTakeoverWindow(target: ComputerTarget, signal: AbortSignal): Promise<void> {
    await this.ensureStarted();
    await this.rpc('set_scope', { allowedAppIds: [target.appId], allowAllApps: false, allowChildSurfaces: false,
      deliveryMode: 'background' }, signal);
  }

  async validateTakeoverWindow(target: ComputerTarget, signal: AbortSignal): Promise<void> {
    const window = await this.readTakeoverWindow(target, signal, false);
    target.width = Math.round(window.bounds.width);
    target.height = Math.round(window.bounds.height);
    target.geometryRevision = hash(JSON.stringify(window.bounds));
  }

  private async readTakeoverWindow(target: ComputerTarget, signal: AbortSignal, requireOriginalGeometry = false) {
    await this.ensureStarted();
    const { windows } = z.object({ windows: z.array(WindowEntrySchema) }).parse(
      await this.rpc('list_windows', { pid: target.pid, includeChildSurfaces: false }, signal),
    );
    const window = windows.find(candidate => matchesTakeoverWindow(candidate, target));
    if (!window || requireOriginalGeometry && hash(JSON.stringify(window.bounds)) !== target.geometryRevision) {
      throw new Error('COMPUTER_TAKEOVER_TARGET_CHANGED');
    }
    return window;
  }

  async resolveTakeoverTarget(target: ComputerTarget, signal: AbortSignal): Promise<ComputerTarget> {
    this.windowsInputObservation = undefined;
    await this.syncScope([...new Set([...this.allowedAppIds, target.appId])], this.deliveryMode);
    const window = await this.readTakeoverWindow(target, signal, false);
    const current = { ...target, width: Math.round(window.bounds.width), height: Math.round(window.bounds.height),
      geometryRevision: hash(JSON.stringify(window.bounds)) };
    this.lastWindowBounds = window.bounds;
    this.lastTarget = current;
    return current;
  }

  async clickTakeoverWindow(target: ComputerTarget, point: { x: number; y: number; button?: 'left' | 'right'; count?: 1 | 2 }, signal: AbortSignal): Promise<void> {
    await this.dispatchTakeoverInput(target, {
      type: 'click',
      x: point.x,
      y: point.y,
      ...(point.button ? { button: point.button } : {}),
      ...(point.count ? { count: point.count } : {}),
    }, signal);
  }

  async dispatchTakeoverInput(
    target: ComputerTarget,
    input:
      | { type: 'click'; x: number; y: number; button?: 'left' | 'right'; count?: 1 | 2 }
      | { type: 'scroll'; x: number; y: number; deltaX: number; deltaY: number }
      | { type: 'drag'; fromX: number; fromY: number; toX: number; toY: number }
      | { type: 'type'; text: string }
      | { type: 'key'; key: string },
    signal: AbortSignal,
  ): Promise<void> {
    if (this.platform !== 'darwin' && this.platform !== 'win32') throw new Error('COMPUTER_INVALID_INPUT');
    signal.throwIfAborted();
    const isNorm = (v: number) => Number.isFinite(v) && v >= 0 && v < 1;
    let payload: Record<string, unknown>;
    if (input.type === 'click') {
      if (!isNorm(input.x) || !isNorm(input.y)) throw new Error('COMPUTER_INVALID_INPUT');
      payload = { kind: 'click', x: input.x, y: input.y, button: input.button ?? 'left', count: input.count ?? 1 };
    } else if (input.type === 'scroll') {
      if (!isNorm(input.x) || !isNorm(input.y) || !Number.isFinite(input.deltaX) || !Number.isFinite(input.deltaY)) {
        throw new Error('COMPUTER_INVALID_INPUT');
      }
      payload = {
        kind: 'scroll',
        x: input.x,
        y: input.y,
        deltaX: Math.max(-2000, Math.min(2000, Math.round(input.deltaX))),
        deltaY: Math.max(-2000, Math.min(2000, Math.round(input.deltaY))),
      };
    } else if (input.type === 'drag') {
      if (!isNorm(input.fromX) || !isNorm(input.fromY) || !isNorm(input.toX) || !isNorm(input.toY)) {
        throw new Error('COMPUTER_INVALID_INPUT');
      }
      payload = { kind: 'drag', fromX: input.fromX, fromY: input.fromY, toX: input.toX, toY: input.toY };
    } else if (input.type === 'type') {
      if (!input.text || input.text.length > 512) throw new Error('COMPUTER_INVALID_INPUT');
      payload = { kind: 'typeText', text: input.text };
    } else {
      if (!input.key) throw new Error('COMPUTER_INVALID_INPUT');
      payload = { kind: 'pressKey', key: input.key };
    }
    await this.ensureStarted();
    const result = GuiBatchResponseSchema.parse(await this.rpc('gui_takeover_input', {
      pid: target.pid,
      windowId: target.windowId,
      processIdentity: target.processIdentity,
      input: payload,
    }, signal));
    if (result.window?.bounds) {
      target.width = Math.round(result.window.bounds.width);
      target.height = Math.round(result.window.bounds.height);
      target.geometryRevision = hash(JSON.stringify(result.window.bounds));
    }
    if (!result.ok || result.steps[0]?.dispatch !== 'completed') {
      throw new Error(result.errorCode ?? 'COMPUTER_NATIVE_ACTION_FAILED');
    }
  }

  async focusTakeoverWindow(target: ComputerTarget, signal: AbortSignal): Promise<void> {
    await this.ensureStarted();
    await this.rpc('set_scope', { allowedAppIds: [target.appId], allowAllApps: false, allowChildSurfaces: false,
      deliveryMode: 'managedForeground' }, signal);
    await this.focusTarget(target, signal);
  }

  async idle(): Promise<void> {
    if (this.starting || this.stopping || this.allowedAppIds.size) {
      await this.stop();
      return;
    }
    this.lastTarget = undefined;
    this.windowsInputObservation = undefined;
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      void this.stop().catch((err) => log.warn({ err }, 'Idle NativeHcuDriver cleanup failed'));
    }, 30_000);
    this.idleTimer.unref();
  }

  stop(): Promise<void> {
    clearTimeout(this.idleTimer);
    this.generation++;
    this.windowsInputObservation = undefined;
    if (!this.stopping) {
      this.stopping = (async () => {
        const child = this.child;
        if (child && child.exitCode === null && child.signalCode === null) {
          const exited = new Promise<boolean>(resolve => child.once('exit', () => resolve(true)));
          void this.rpc('shutdown', {}).catch(() => {});
          if (!await Promise.race([exited, delay(500, false)])) {
            child.kill('SIGKILL');
            if (!await Promise.race([exited, delay(500, false)])) {
              throw new Error('COMPUTER_DRIVER_CLEANUP_UNCONFIRMED');
            }
          }
        }
        this.rl?.close();
        this.rl = undefined;
        this.child = undefined;
        this.lastTarget = undefined;
        this.lastLayoutDigest = undefined;
        this.lastFrameDigest = undefined;
        this.deliveryMode = 'background';
        this.allowedAppIds.clear();
      })().finally(() => {
        this.stopping = undefined;
      });
    }
    return this.stopping;
  }
}
