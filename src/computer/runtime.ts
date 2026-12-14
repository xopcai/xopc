import { rejectUnbudgetedCloudTransport } from '../providers/xopc-cloud-credit-budget.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import {
  COMPUTER_CONTROL_TOOL, REMOTE_COMPUTER_CONTROL_TOOL, computerActionInputCount, ComputerActionSchema,
  ComputerAxBatchStepSchema, ComputerAxQuerySchema, ComputerBoundsSchema, ComputerDeliveryModeSchema,
  ComputerOcrBlockSchema, ComputerTransportTimingSchema, ComputerAppSchema, ComputerWindowSchema, ComputerObservationSchema,
  type ActionEnvelope, type ComputerCommand, type ComputerModelBinding, type ComputerObservation,
} from '@xopcai/computer-control-contract';
import { hasReviewedDesktopExecutionStop, type ReviewedDesktopExecutionScope } from '../storage/sqlite/desktop-operation-repository.js';
import { hasVerifiedDesktopExecutionStop } from '../storage/sqlite/desktop-execution-stop-repository.js';
import { deviceCapabilityAllowed } from '../endpoint-tools/device-capability-grants.js';
import type { EndpointConnectionSnapshot } from '../endpoint-tools/registry.js';
import type { EndpointToolRuntime } from '../endpoint-tools/runtime.js';
import type { Config } from '../config/schema.js';
import { resolveEffectiveAgentConfigForSession } from '../config/agent-profile.js';
import { getApiKey, resolveModel } from '../providers/index.js';
import { createComputerModelAdapter, predictComputerStep, readComputerJson, type ComputerStepAdapter } from './model-adapter.js';
import { enterComputerControl, leaveComputerControl } from './control-guard.js';
import { computerModelProfile, ComputerServiceLimitsSchema, type ComputerServiceLimits } from './model-policy.js';
import { groundComputerAction } from './semantic-actions.js';
import { ComputerFlowCapture, ComputerFlowStore, computerFlowMetadata, computerFlowHint, type ComputerFlowRepository } from './flows.js';
import { ComputerSessionDiagnostics, ComputerNativeTimingSchema, type ComputerBatchCheckpoint, type ComputerNativeTiming, type ComputerSessionReport } from './diagnostics.js';
import { computerAgentTurn, clearComputerFrames, hasVisualComputerAgentTurn, retainComputerFrame } from './agent-context.js';
import { executeComputerProgram, type ComputerProgramHost } from './program-runtime.js';
import { ComputerProgramArgumentError, parseComputerProgramArguments } from './program-arguments.js';
import { computerBatchCheckpointRecovery, executeComputerBatch } from './batch.js';
import { selectNativeOption } from './popup.js';
import { ComputerDiagnosticSchema, ComputerOperationError, computerDiagnostic, computerRecovery } from './errors.js';
import { ComputerStabilityTracker } from './stability-diagnostics.js';
import { computerTransitionImage } from './transition-image.js';
import { ComputerScreenshotRegionSchema, cropComputerScreenshot, type ComputerScreenshotRegion } from './screenshot-region.js';
import { locateVisualElement, type GrounderLocateResult } from './grounder.js';
import { compressComputerFrameWithinBudget } from './frame-compression.js';
import { renderVisualOverlayWithinBudget, type VisualOverlayBox, type VisualOverlayOptions } from './visual-overlay.js';
import { invokeComputerCommand } from './endpoint-transport.js';
import { createLogger } from '../utils/logger.js';
import { computerTakeoverResumeTarget } from './assistance.js';
import { ComputerExpectationSchema, ComputerTaskState, verifyComputerExpectation, verifyComputerFieldRef,
  type ComputerExpectation, type ComputerVerification } from './task-state.js';

const log = createLogger('ComputerRuntime');

async function prepareVisualAttachment(image: Uint8Array, mimeType: 'image/png' | 'image/jpeg',
  width: number, height: number, options: VisualOverlayOptions) {
  const overlaid = await renderVisualOverlayWithinBudget(image, width, height, options);
  if (overlaid) return overlaid;
  const clean = await compressComputerFrameWithinBudget(image, mimeType);
  if (!clean) throw new Error('COMPUTER_FRAME_LIMIT');
  return { ...clean, gridStep: undefined };
}

const Reply = z.object({
  status: z.enum(['pending_authorization', 'ready', 'running', 'pending_action', 'paused', 'stopped']),
  sessionId: z.string(), brokerEpoch: z.string(), generation: z.number().int().nonnegative(),
  grantId: z.string().optional(),
  deliveryMode: ComputerDeliveryModeSchema.optional(),
  activeTargetKey: z.string().optional(),
  boundTargets: z.array(z.object({ targetKey: z.string(), appId: z.string(), windowId: z.string(), width: z.number(), height: z.number() }).strict()).optional(),
  observation: ComputerObservationSchema.optional(),
  nativeMs: ComputerNativeTimingSchema.optional(),
  transportTiming: ComputerTransportTimingSchema.optional(),
  errorCode: z.string().optional(),
  diagnostic: ComputerDiagnosticSchema.optional(),
  apps: z.array(ComputerAppSchema).max(100).optional(), windows: z.array(ComputerWindowSchema).max(100).optional(),
  axQuery: z.object({ elementsComplete: z.boolean(), elements: z.array(z.record(z.string(), z.unknown())) }).strict().optional(),
  axDiff: z.record(z.string(), z.unknown()).optional(),
  ocrBlocks: z.array(ComputerOcrBlockSchema).optional(),
  zoom: z.object({
    width: z.number().int().positive(), height: z.number().int().positive(), scaleFactor: z.number().positive(),
    imageToWindow: z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]),
    region: ComputerBoundsSchema,
  }).strict().optional(),
  receipt: z.object({ actionId: z.string(), inputCount: z.number().int().min(1).max(64).optional(), steps: z.array(z.object({ index: z.number().int().min(0).max(63), dispatch: z.enum(['notStarted', 'started', 'completed', 'unknown']), errorCode: z.string().optional() }).strict()).max(64).optional(), dispatch: z.enum(['notStarted', 'started', 'completed', 'unknown']), outcome: z.enum(['applied', 'notApplied', 'unknown']), verification: z.enum(['semantic', 'artifact', 'visual', 'none']), errorCode: z.string().optional() }).optional(),
}).strict();
type ObservationReply = { value: z.infer<typeof Reply>; frame?: Uint8Array; mimeType?: 'image/png' | 'image/jpeg' };
type GoalContext = { observation?: ObservationReply; observationsReused: number; stabilityObservations: number; actionsRemaining: number;
  replanCompletion?: boolean; nativeMs: ComputerNativeTiming };
type Session = {
  id: string; owner: string; endpointId: string; connectionId: string; appRef: string; mode: 'observe' | 'control'; prepare: boolean; windowRef?: string; binding: ComputerModelBinding;
  adapter?: ComputerStepAdapter; programStore?: Record<string, unknown>; createdAt: number; modelRequests: number; actions: number;
  rescues: number; rescueLimit: number;
  releaseTarget?: () => void;
  pending?: ActionEnvelope; controller: AbortController;
  task: ComputerTaskState;
  flowCapture: ComputerFlowCapture; flowScope: string; flowPrincipalId?: string; lastFlowId?: string;
  diagnostics: ComputerSessionDiagnostics;
  executionScope?: ReviewedDesktopExecutionScope;
  pendingContext?: { goal: string; before: ComputerObservation; expectation?: ComputerExpectation; priorVerification?: ComputerVerification; flowId?: string };
  serviceLimits?: ComputerServiceLimits;
  takeoverTargetRef?: string;
  sourceEndpointId?: string;
};
export const ComputerUseInputSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('discover'), query: z.string().max(200) }).strict(),
  z.object({ op: z.literal('open'), appRef: z.string().min(1).max(200), windowRef: z.string().min(1).max(200).optional(),
    mode: z.enum(['observe', 'control']), prepare: z.boolean(), planner: z.enum(['gui', 'agent']).optional(),
    deliveryMode: ComputerDeliveryModeSchema.optional(),
    inspect: z.boolean().optional() }).strict(),
  z.object({ op: z.literal('add_window'), appRef: z.string().min(1).max(200), windowRef: z.string().min(1).max(200).optional(), prepare: z.boolean() }).strict(),
  z.object({ op: z.literal('switch_window'), targetKey: z.string().min(1).max(200) }).strict(),
  z.object({ op: z.literal('set_delivery_mode'), deliveryMode: ComputerDeliveryModeSchema }).strict(),
  z.object({ op: z.literal('ax_query'), query: ComputerAxQuerySchema }).strict(),
  z.object({ op: z.literal('ax_batch'), steps: z.array(ComputerAxBatchStepSchema).min(1).max(64) }).strict(),
  z.object({ op: z.literal('gui_zoom'), region: ComputerBoundsSchema }).strict(),
  z.object({ op: z.literal('ocr_read'), region: ComputerBoundsSchema.optional() }).strict(),
  z.object({ op: z.literal('locate'), description: z.string().min(1).max(1000), region: ComputerBoundsSchema.optional() }).strict(),
  z.object({ op: z.literal('observe'), question: z.string().min(1).max(4000).optional(), expect: ComputerExpectationSchema.optional() }).strict(),
  z.object({ op: z.literal('step'), goal: z.string().min(1).max(4000), expect: ComputerExpectationSchema.optional(), flowId: z.uuid().optional() }).strict(),
  z.object({ op: z.literal('exec'), code: z.string().max(65536), maxActions: z.number().int().min(1).max(64).optional(),
    timeoutMs: z.number().int().min(100).max(120000).optional() }).strict(),
  z.object({ op: z.literal('run'), goal: z.string().min(1).max(4000), expect: ComputerExpectationSchema,
    maxActions: z.number().int().min(1).max(12).optional() }).strict(),
  z.object({ op: z.literal('close'), saveFlowAs: z.string().trim().min(1).max(160).optional() }).strict(),
  z.object({ op: z.literal('flows') }).strict(),
  z.object({ op: z.literal('forget_flow'), flowId: z.uuid() }).strict(),
  z.object({ op: z.literal('report') }).strict(),
]);
export type ComputerUseInput = z.infer<typeof ComputerUseInputSchema>;
export interface ComputerPublicResult {
  status: string; sessionId: string; planner?: 'gui' | 'agent'; sessionRetained?: boolean; output?: string; scriptError?: string; scriptErrorMessage?: string; imageRef?: string; pending?: boolean; summary?: string;
  imageKind?: 'before_after' | 'region';
  imageRegion?: ComputerScreenshotRegion;
  deliveryMode?: z.infer<typeof ComputerDeliveryModeSchema>;
  activeTargetKey?: string;
  boundTargets?: Array<{ targetKey: string; appId: string; windowId: string; width: number; height: number }>;
  axQuery?: { elementsComplete: boolean; elements: Array<Record<string, unknown>> };
  axDiff?: Record<string, unknown>;
  ocrBlocks?: z.infer<typeof ComputerOcrBlockSchema>[];
  zoom?: { width: number; height: number; scaleFactor: number; imageToWindow: [number, number, number, number, number, number]; region: z.infer<typeof ComputerBoundsSchema> };
  located?: GrounderLocateResult;
  receipts?: Array<NonNullable<z.infer<typeof Reply>['receipt']>>;
  receipt?: z.infer<typeof Reply>['receipt']; claimedSuccess?: boolean; verified?: boolean;
  verification?: ComputerVerification;
  checkpoint?: ComputerBatchCheckpoint;
  budget?: { actionsRemaining: number; modelRequestsRemaining: number; rescuesRemaining: number; expiresAt: number; serviceLimits?: ComputerServiceLimits };
  handoff?: { recentActions: Array<{ goal: string; action: string; dispatch: string; outcome: string; verification?: ComputerVerification }> };
  observation?: { id: string; width: number; height: number };
  errorCode?: string;
  diagnostic?: z.infer<typeof ComputerDiagnosticSchema>;
  nextAction?: string;
  apps?: z.infer<typeof ComputerAppSchema>[];
  windows?: z.infer<typeof ComputerWindowSchema>[];
  reportId?: string;
  report?: ComputerSessionReport;
  flows?: ReturnType<typeof computerFlowMetadata>[];
  savedFlow?: ReturnType<typeof computerFlowMetadata>;
  run?: { actionsExecuted: number; modelRequests: number; observationsReused: number; stabilityObservations: number; elapsedMs: number; phaseMs: ComputerSessionReport['phaseMs']; nativeMs: ComputerNativeTiming;
    stopReason: 'condition_satisfied' | 'condition_present' | 'action_limit' | 'time_limit' | 'handoff' };
}

export class ComputerRuntime {
  private readonly sessions = new Map<string, Session>();
  private readonly operations = new Map<string, AbortController>();
  private readonly reports = new Map<string, { diagnostics: ComputerSessionDiagnostics; expiresAt: number }>();
  private readonly openingReports = new Map<string, ComputerSessionDiagnostics>();
  constructor(private readonly endpoints: EndpointToolRuntime, private readonly getConfig: () => Config,
    private readonly getTurnEndpoint?: (owner: string) => string | undefined,
    private readonly flowStore: ComputerFlowRepository = new ComputerFlowStore()) {}

  async execute(owner: string, input: ComputerUseInput, signal?: AbortSignal, execution?: { toolCallId: string; runId?: string }): Promise<ComputerPublicResult> {
    input = ComputerUseInputSchema.parse(input);
    if (!owner) throw new Error('COMPUTER_CONVERSATION_REQUIRED');
    const stale = this.sessions.get(owner);
    if (stale && !this.operations.has(owner) && this.verifiedRemoteStop(stale)) this.forget(stale);
    let active = this.sessions.get(owner);
    const resume = computerTakeoverResumeTarget(owner, execution?.runId);
    if (resume && active && active.takeoverTargetRef !== resume.targetReference && input.op !== 'close') {
      if (this.operations.has(owner) || !await this.close(owner)) throw new Error('COMPUTER_TAKEOVER_RELEASE_UNCONFIRMED');
      active = undefined;
    }
    if (active && !['close', 'report', 'flows', 'forget_flow'].includes(input.op)) this.assertTarget(owner, active);
    if (input.op === 'flows' || input.op === 'forget_flow') {
      signal?.throwIfAborted();
      const scope = this.flowScope(owner);
      return input.op === 'flows' ? { status: 'flows', sessionId: 'none', flows: this.flowStore.list(scope).map(computerFlowMetadata) }
        : { status: this.flowStore.delete(scope, input.flowId) ? 'flow_deleted' : 'flow_not_found', sessionId: 'none' };
    }
    if (input.op === 'report') {
      const report = this.getReport(owner);
      return { status: report ? 'report' : 'no_report', sessionId: report?.sessionId ?? 'none', ...(report ? { report } : {}) };
    }
    if (input.op === 'close') {
      const session = this.sessions.get(owner);
      const sessionId = session?.id ?? 'none';
      const canSaveFlow = session && !session.pending && !this.operations.has(owner) && !signal?.aborted && session.mode === 'control';
      const handoff = { recentActions: (session?.task.history ?? []).map(({ goal, action, dispatch, outcome, verification }) => ({ goal, action, dispatch, outcome, verification })) };
      const released = await this.close(owner);
      const report = this.getReport(owner);
      let savedFlow: ComputerPublicResult['savedFlow'];
      if (input.saveFlowAs && released) {
        if (!canSaveFlow || !report || report.failure || report.counters.unknownDispatches || report.counters.takeovers) {
          return { status: 'stopped', sessionId, errorCode: 'COMPUTER_FLOW_NOT_VERIFIED', report,
            nextAction: 'Control was released. Save only a complete native navigation sequence with a final verified selected condition or positive page-specific text and no failure or takeover.' };
        }
        let draft;
        try { draft = session.flowCapture.finish(input.saveFlowAs, session.endpointId); }
        catch { return { status: 'stopped', sessionId, errorCode: 'COMPUTER_FLOW_NOT_VERIFIED', report,
          nextAction: 'Control was released. Only a complete native navigation sequence with non-sensitive labels and a final verified selected condition or positive page-specific text can be saved.' }; }
        try { savedFlow = computerFlowMetadata(this.flowStore.save(session.flowScope, { ...draft, ...(session.flowPrincipalId ? { principalId: session.flowPrincipalId } : {}) })); }
        catch { return { status: 'stopped', sessionId, errorCode: 'COMPUTER_FLOW_SAVE_FAILED', report,
          nextAction: 'Control was released; no reusable flow was confirmed saved. Check native verification, non-sensitive labels and local storage. Do not repeat desktop input to save a flow.' }; }
      }
      return released ? { status: 'stopped', sessionId, handoff,
        ...(savedFlow ? { savedFlow } : {}),
        ...(report ? { report } : {}),
        nextAction: 'Desktop control is released. Continue with an appropriate authorized tool; this does not permit bypassing a desktop refusal.' }
        : { status: 'stop_unconfirmed', sessionId, errorCode: 'COMPUTER_RELEASE_UNCONFIRMED', report, nextAction: computerRecovery('COMPUTER_RELEASE_UNCONFIRMED') };
    }
    if (this.operations.has(owner)) throw new Error('COMPUTER_BUSY');
    const operation = new AbortController(); this.operations.set(owner, operation);
    const diagnostics = this.sessions.get(owner)?.diagnostics ?? (input.op === 'open' ? new ComputerSessionDiagnostics() : undefined);
    if (diagnostics) this.openingReports.set(owner, diagnostics);
    try {
      const operationSignal = signal ? AbortSignal.any([signal, operation.signal]) : operation.signal;
      const result = input.op === 'exec' ? await this.executeProgram(owner, input, operationSignal, execution)
        : input.op === 'run' ? await this.executeGoal(owner, input, operationSignal, diagnostics)
        : ['add_window', 'switch_window', 'set_delivery_mode', 'ax_query', 'ax_batch', 'gui_zoom', 'ocr_read', 'locate'].includes(input.op)
          ? await this.executeHcu(owner, input as Extract<ComputerUseInput, { op: 'add_window' | 'switch_window' | 'set_delivery_mode' | 'ax_query' | 'ax_batch' | 'gui_zoom' | 'ocr_read' | 'locate' }>, operationSignal, execution)
        : await this.executeInput(owner, input as Exclude<ComputerUseInput, { op: 'close' | 'report' | 'flows' | 'forget_flow' | 'run' | 'exec' | 'add_window' | 'switch_window' | 'set_delivery_mode' | 'ax_query' | 'ax_batch' | 'gui_zoom' | 'ocr_read' | 'locate' }>, operationSignal, diagnostics, undefined, resume);
      if (result.errorCode) diagnostics?.fail(result.diagnostic ? new ComputerOperationError(result.diagnostic) : new Error(result.errorCode),
        diagnostics.phase, result.receipt?.dispatch ?? 'notStarted');
      if (diagnostics && !this.sessions.has(owner)) this.retainReport(owner, diagnostics);
      return { ...result, ...(diagnostics ? { reportId: diagnostics.snapshot().reportId,
        ...(result.errorCode || result.receipt?.dispatch === 'unknown' ? { report: diagnostics.snapshot() } : {}) } : {}) };
    } catch (error) {
      diagnostics?.fail(error, diagnostics.phase, undefined, !!signal?.aborted || operation.signal.aborted);
      if (diagnostics && !this.sessions.has(owner)) { diagnostics.finish(true); this.retainReport(owner, diagnostics); }
      if (diagnostics) {
        const report = diagnostics.snapshot();
        log.warn({ reportId: report.reportId, conversationId: owner, sessionId: report.sessionId, ...report.failure },
          `Computer operation failed: ${report.failure?.errorCode}`);
      }
      throw error;
    } finally {
      if (this.operations.get(owner) === operation) this.operations.delete(owner);
      if (this.openingReports.get(owner) === diagnostics) this.openingReports.delete(owner);
    }
  }
  private flowScope(owner: string): string {
    const effective = resolveEffectiveAgentConfigForSession(owner).config;
    return JSON.stringify([effective.id, effective.workspace]);
  }
  private async executeProgram(owner: string, input: Extract<ComputerUseInput, { op: 'exec' }>, signal: AbortSignal,
    execution?: { toolCallId: string }): Promise<ComputerPublicResult> {
    const s = this.sessions.get(owner);
    if (!s) throw new Error('COMPUTER_OPEN_REQUIRED');
    if (!('planner' in s.binding) || s.binding.planner !== 'agent' || !execution) throw new Error('COMPUTER_PLANNER_MISMATCH');
    const turn = computerAgentTurn(owner);
    if (JSON.stringify(turn.binding) !== JSON.stringify(s.binding)) { await this.close(owner); throw new Error('COMPUTER_AGENT_MODEL_CHANGED'); }
    const combined = AbortSignal.any([signal, s.controller.signal]);
    let current: ObservationReply | undefined;
    let checkpoint: ComputerBatchCheckpoint | undefined;
    let awaitingFreshObservation: string | undefined;
    let actions = 0;
    const reserveInputs = (count: number) => {
      if (actions + count > (input.maxActions ?? 6) || count > this.budget(s).actionsRemaining) {
        throw new Error('COMPUTER_ACTION_BUDGET');
      }
      actions += count;
    };
    const receipts: Array<NonNullable<ComputerPublicResult['receipt']>> = [];
    type Attachment = Pick<ComputerPublicResult, 'imageRef' | 'imageKind' | 'imageRegion'>;
    let attachment: Attachment | undefined;
    const retainFrame = (bytes: Uint8Array, mimeType: string, details?: Omit<Attachment, 'imageRef'>) => {
      attachment = { imageRef: retainComputerFrame(owner, execution.toolCallId, bytes, mimeType), ...details };
      return attachment;
    };
    const observe = async (observationSignal = combined) => {
      current?.frame?.fill(0);
      current = await this.send(s, { op: 'observe', sessionId: s.id, owner }, observationSignal);
      if (current.value.status !== 'ready' || current.value.errorCode || !current.value.observation) {
        if (current.value.diagnostic) throw new ComputerOperationError(current.value.diagnostic);
        throw new Error(current.value.errorCode ?? 'COMPUTER_NOT_READY');
      }
      const observation = current.value.observation;
      if (observation.id !== awaitingFreshObservation) awaitingFreshObservation = undefined;
      let data: Record<string, unknown>;
      try { data = JSON.parse(observation.summary); }
      catch { data = { text: observation.summary, elements: [], truncated: true }; }
      return { ...data, snapshotId: observation.id, imageSize: { width: observation.imageWidth, height: observation.imageHeight } };
    };
    const snapshot = (id: string) => {
      const observation = current?.value.observation;
      if (!observation || observation.id !== id || Date.now() - observation.capturedAt > 5000) throw new Error('COMPUTER_STALE_OBSERVATION');
      return observation;
    };
    try {
      const host: ComputerProgramHost = async (method, args, callSignal) => {
        callSignal.throwIfAborted();
        if (!this.getConfig().computer.enabled || Date.now() - s.createdAt >= this.getConfig().computer.maxSessionDurationMs) throw new Error('COMPUTER_SESSION_BUDGET');
        if (JSON.stringify(computerAgentTurn(owner).binding) !== JSON.stringify(s.binding)) throw new Error('COMPUTER_AGENT_MODEL_CHANGED');
        await turn.authorize?.(method, args);
        const parse = <Schema extends z.ZodType>(schema: Schema, value: unknown = args) => parseComputerProgramArguments(method, schema, value);
        const hostResult = await (async () => {
        if (method === 'axQuery') {
          const query = parse(ComputerAxQuerySchema, args ?? {});
          const reply = await this.send(s, { op: 'ax_query', sessionId: s.id, owner, query }, callSignal);
          return reply.value.axQuery ?? { elementsComplete: false, elements: [] };
        }
        if (method === 'axBatch') {
          if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
          if (awaitingFreshObservation) throw new Error('COMPUTER_BATCH_REOBSERVE_REQUIRED');
          const value = parse(z.object({ steps: z.array(ComputerAxBatchStepSchema).min(1).max(64) }).strict());
          reserveInputs(value.steps.length);
          current?.frame?.fill(0);
          current = undefined;
          clearComputerFrames(owner);
          attachment = undefined;
          const reply = await this.dispatchAxBatch(s, value.steps, callSignal);
          if (reply.receipt) receipts.push(reply.receipt);
          return reply;
        }
        if (method === 'zoom') {
          const value = parse(z.object({ region: ComputerBoundsSchema, grid: z.boolean().optional() }).strict());
          const reply = await this.send(s, { op: 'gui_zoom', sessionId: s.id, owner, region: value.region }, callSignal);
          let overlaid: Awaited<ReturnType<typeof prepareVisualAttachment>> | undefined;
          try {
            if (reply.frame && reply.mimeType) {
              let bytes: Uint8Array = reply.frame;
              let mimeType: string = reply.mimeType;
              let gridStep: number | undefined;
              let gridCoordinateSpace: 'window_pixels' | 'crop_pixels' | undefined;
              if (value.grid && reply.value.zoom) {
                const isNativeOneToOne = reply.value.zoom.scaleFactor === 1;
                overlaid = await prepareVisualAttachment(reply.frame, reply.mimeType, reply.value.zoom.width, reply.value.zoom.height, {
                  grid: true,
                  ...(isNativeOneToOne ? { originOffset: { x: Math.round(value.region.x), y: Math.round(value.region.y) } } : {}),
                });
                callSignal.throwIfAborted();
                bytes = overlaid.bytes;
                mimeType = overlaid.mimeType;
                gridStep = overlaid.gridStep;
                gridCoordinateSpace = isNativeOneToOne ? 'window_pixels' : 'crop_pixels';
              }
              retainFrame(bytes, mimeType, {
                imageKind: 'region',
                imageRegion: {
                  x: Math.round(value.region.x), y: Math.round(value.region.y),
                  width: Math.round(value.region.width), height: Math.round(value.region.height),
                },
              });
              return {
                zoom: reply.value.zoom,
                attached: true,
                ...(gridStep ? { gridStep, gridCoordinateSpace } : {}),
              };
            }
            return { zoom: reply.value.zoom, attached: false };
          } finally {
            overlaid?.bytes.fill(0);
            reply.frame?.fill(0);
          }
        }
        if (method === 'ocr') {
          const value = parse(z.object({ region: ComputerBoundsSchema.optional() }).strict(), args ?? {});
          const reply = await this.send(s, { op: 'ocr_read', sessionId: s.id, owner, ...(value.region ? { region: value.region } : {}) }, callSignal);
          return { blocks: reply.value.ocrBlocks ?? [] };
        }
        if (method === 'locate') {
          const value = parse(z.object({ description: z.string().min(1).max(1000), region: ComputerBoundsSchema.optional() }).strict());
          const located = await this.locateOnSession(owner, s, value.description, value.region, callSignal, execution?.toolCallId);
          return located;
        }
        if (method === 'switchWindow') {
          const value = parse(z.object({ targetKey: z.string().min(1).max(200) }).strict());
          const reply = await this.send(s, { op: 'switch_window', sessionId: s.id, owner, targetKey: value.targetKey }, callSignal);
          if (!reply.value.errorCode) {
            current?.frame?.fill(0);
            current = undefined;
            clearComputerFrames(owner);
            attachment = undefined;
          }
          return { activeTargetKey: reply.value.activeTargetKey, boundTargets: reply.value.boundTargets };
        }
        if (method === 'remember') {
          const value = parse(z.object({ kind: z.enum(['requirement', 'progress']), text: z.string().min(1).max(600) }).strict());
          s.task.addNote(value.kind, value.text);
          return { notes: s.task.notes };
        }
        if (method === 'selectOption') {
          if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
          return selectNativeOption(args, host, {
            remainingInputs: Math.min((input.maxActions ?? 6) - actions, this.budget(s).actionsRemaining),
            signal: callSignal,
            state: id => ({ ...JSON.parse(snapshot(id).summary), snapshotId: id }),
          });
        }
        if (method === 'batch') {
          if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
          return executeComputerBatch(args, host, {
            remainingInputs: (input.maxActions ?? 6) - actions, signal: callSignal,
            state: id => {
              const observation = snapshot(id);
              let data: Record<string, unknown>;
              try { data = JSON.parse(observation.summary); }
              catch { data = { text: observation.summary, elements: [], truncated: true }; }
              return { ...data, snapshotId: id };
            },
            verify: async expect => {
              const verification = await this.verifyExpectation(s, expect, current?.value.observation, callSignal);
              if (verification?.status === 'satisfied' && current?.value.observation) {
                s.flowCapture.recordCondition(current.value.observation, expect, verification);
              }
              return verification;
            },
            observation: () => ({ stateDigest: current?.value.observation?.stateDigest,
              deliveryMode: current ? current.value.deliveryMode ?? 'background' : undefined }),
            checkpoint: (value, verification) => {
              checkpoint = value;
              if (value.condition !== 'satisfied') awaitingFreshObservation = current?.value.observation?.id;
              s.diagnostics.checkpoint(value, verification);
            },
          });
        }
        if (method === 'observe') {
          const options = parse(z.object({ visual: z.boolean().optional() }).strict(), args ?? {});
          const state = await observe(callSignal);
          if (options.visual && current?.frame && current.mimeType) retainFrame(current.frame, current.mimeType);
          return state;
        }
        if (method === 'emitScreenshot') {
          const value = parse(z.object({
            snapshotId: z.string(),
            region: ComputerScreenshotRegionSchema.optional(),
            grid: z.boolean().optional(),
            ocrBoxes: z.boolean().optional(),
          }).strict());
          const observation = snapshot(value.snapshotId);
          if (!current?.frame || !current.mimeType) throw new Error('COMPUTER_FRAME_REQUIRED');
          let boxes: VisualOverlayBox[] | undefined;
          let anchors: Array<{ id: number; text: string; center: { x: number; y: number }; bounds: z.infer<typeof ComputerBoundsSchema> }> | undefined;
          if (value.ocrBoxes) {
            const ocrReply = await this.send(s, { op: 'ocr_read', sessionId: s.id, owner, ...(value.region ? { region: value.region } : {}) }, callSignal);
            callSignal.throwIfAborted();
            snapshot(value.snapshotId);
            const blocks = ocrReply.value.ocrBlocks ?? [];
            anchors = blocks.slice(0, 64).map((block, index) => ({
              id: index + 1,
              text: block.text,
              bounds: block.bounds,
              center: {
                x: Math.round(block.bounds.x + block.bounds.width / 2),
                y: Math.round(block.bounds.y + block.bounds.height / 2),
              },
            }));
            boxes = anchors.map(({ id, bounds }) => ({ id, bounds }));
          }
          if (!value.region) {
            if (!value.grid && !boxes?.length) {
              const ref = retainFrame(current.frame, current.mimeType);
              return { ...ref, ...(anchors ? { anchors } : {}) };
            }
            const sourceFrame = current.frame;
            const overlaid = await prepareVisualAttachment(sourceFrame, current.mimeType, observation.imageWidth, observation.imageHeight, {
              grid: value.grid,
              boxes,
            });
            try {
              callSignal.throwIfAborted();
              snapshot(value.snapshotId);
              const ref = retainFrame(overlaid.bytes, overlaid.mimeType);
              return {
                ...ref,
                ...(overlaid.gridStep ? { gridStep: overlaid.gridStep, gridCoordinateSpace: 'window_pixels' as const } : {}),
                ...(anchors ? { anchors } : {}),
              };
            } finally { if (overlaid.bytes !== sourceFrame) overlaid.bytes.fill(0); }
          }
          const crop = await cropComputerScreenshot(current.frame, observation.imageWidth, observation.imageHeight, value.region);
          let overlaid: Awaited<ReturnType<typeof prepareVisualAttachment>> | undefined;
          try {
            callSignal.throwIfAborted();
            snapshot(value.snapshotId);
            let bytes: Uint8Array = crop;
            if (value.grid || boxes?.length) {
              overlaid = await prepareVisualAttachment(crop, 'image/png', value.region.width, value.region.height, {
                grid: value.grid,
                originOffset: { x: value.region.x, y: value.region.y },
                boxes,
              });
              bytes = overlaid.bytes;
            }
            const ref = retainFrame(bytes, overlaid?.mimeType ?? 'image/png', { imageKind: 'region', imageRegion: value.region });
            return {
              ...ref,
              ...(overlaid?.gridStep ? { gridStep: overlaid.gridStep, gridCoordinateSpace: 'window_pixels' as const } : {}),
              ...(anchors ? { anchors } : {}),
            };
          } finally {
            overlaid?.bytes.fill(0);
            crop.fill(0);
          }
        }
        if (method === 'resolve') {
          const value = parse(z.object({ snapshotId: z.string(), role: z.string().max(100), label: z.string().max(300) }).strict());
          let data: Record<string, unknown>;
          try { data = JSON.parse(snapshot(value.snapshotId).summary); }
          catch { throw new Error('COMPUTER_ELEMENT_REF_REQUIRED'); }
          if (data.truncated || !Array.isArray(data.elements)) throw new Error('COMPUTER_ELEMENT_REF_REQUIRED');
          const candidates = data.elements.filter((e: Record<string, unknown>) => e.role === value.role && e.label === value.label && e.in_web_content !== true);
          if (candidates.length !== 1 || typeof candidates[0].ref !== 'string') throw new Error('COMPUTER_ELEMENT_REF_REQUIRED');
          return candidates[0];
        }
        if (method === 'verify' || method === 'waitFor') {
          const value = parse(z.object({ expect: ComputerExpectationSchema, timeoutMs: z.number().int().min(0).max(5000).optional(), fresh: z.boolean().optional() }).strict());
          const deadline = Date.now() + (method === 'waitFor' ? value.timeoutMs ?? 2000 : 0);
          for (let sample = 0; sample < 20; sample++) {
            const cached = current?.value.observation;
            const reuse = sample === 0 && !value.fresh && cached && Date.now() - cached.capturedAt >= 0 && Date.now() - cached.capturedAt <= 5000;
            let state: Record<string, unknown>;
            if (reuse) {
              try { state = { ...JSON.parse(cached.summary), snapshotId: cached.id }; }
              catch { state = { text: cached.summary, elements: [], truncated: true, snapshotId: cached.id }; }
            } else state = await observe(callSignal);
            const verification = await this.verifyExpectation(s, value.expect, current?.value.observation, callSignal);
            s.diagnostics.verify(verification);
            if (verification?.status === 'satisfied' && current?.value.observation) {
              s.flowCapture.recordCondition(current.value.observation, value.expect, verification);
            }
            if (verification?.status === 'satisfied' || Date.now() >= deadline || sample === 19) return { ...state, verification, observationReused: Boolean(reuse) };
            const reduceAnimations = this.getConfig().computer.reduceAnimations === true;
            const pollBaseMs = reduceAnimations ? 15 : 25;
            const pollCapMs = reduceAnimations ? 100 : 200;
            await delay(Math.min(pollBaseMs * 2 ** Math.min(sample, 3), pollCapMs, Math.max(0, deadline - Date.now())), undefined, { signal: callSignal });
          }
        }
        if (method === 'act') {
          if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
          const value = parse(z.object({ snapshotId: z.string(), action: ComputerActionSchema, expect: ComputerExpectationSchema.optional(),
            visualTransition: z.boolean().optional() }).strict());
          const clickPoint = value.action.kind === 'click' && value.action.button === 'left' && value.action.count === 1
            ? value.action.point : undefined;
          if (value.visualTransition && !clickPoint && value.action.kind !== 'activate') {
            throw new ComputerProgramArgumentError('act', 'visualTransition requires a single left click or native activation');
          }
          const before = snapshot(value.snapshotId);
          if (awaitingFreshObservation) throw new Error('COMPUTER_BATCH_REOBSERVE_REQUIRED');
          const priorVerification = value.expect?.kind === 'fieldRef' || value.expect?.kind === 'selected'
            ? await this.verifyExpectation(s, value.expect, before, callSignal) : undefined;
          reserveInputs(computerActionInputCount(value.action));
          const action = groundComputerAction(value.action, before);
          s.task.assertProgress(action, before);
          s.pendingContext = { goal: 'Authorized main-agent UI program', before, expectation: value.expect, priorVerification };
          const envelope: ActionEnvelope = { actionId: randomUUID(), sessionId: s.id, observationId: before.id,
            brokerEpoch: before.brokerEpoch, generation: before.generation, grantId: current!.value.grantId!,
            deadlineAt: Date.now() + 120_000, action };
          const context: GoalContext = { observationsReused: 0, stabilityObservations: 0, actionsRemaining: computerActionInputCount(action),
            nativeMs: { precheckMs: 0, inputMs: 0, postObserveMs: 0 } };
          clearComputerFrames(owner); attachment = undefined;
          const previousFrame = value.visualTransition ? current?.frame : undefined;
          if (!previousFrame) current?.frame?.fill(0);
          current = undefined;
          try {
            const reply = await this.dispatchAction(s, envelope, callSignal, context);
            current = context.observation;
            if (reply.receipt) receipts.push(reply.receipt);
            if (reply.errorCode || reply.receipt?.dispatch !== 'completed') {
              if (reply.diagnostic) throw new ComputerOperationError(reply.diagnostic);
              throw new Error(reply.errorCode ?? 'COMPUTER_NATIVE_ACTION_FAILED');
            }
            const after = current?.value.observation;
            let visualTransition: 'attached' | 'unavailable' | undefined;
            if (value.visualTransition) {
              visualTransition = 'unavailable';
              if (previousFrame && current?.frame && after && current.value.grantId === envelope.grantId
                && after.sessionId === before.sessionId && after.brokerEpoch === before.brokerEpoch && after.generation === before.generation
                && after.target.appId === before.target.appId && after.target.processIdentity === before.target.processIdentity
                && after.target.windowId === before.target.windowId
                && after.imageWidth === before.imageWidth && after.imageHeight === before.imageHeight) {
                const comparison = await computerTransitionImage(previousFrame, current.frame, before.imageWidth, before.imageHeight, clickPoint);
                if (comparison) {
                  try {
                    callSignal.throwIfAborted();
                    retainFrame(comparison, 'image/jpeg', { imageKind: 'before_after' });
                    visualTransition = 'attached';
                  } finally { comparison.fill(0); }
                }
              }
            }
            let state: Record<string, unknown> = {};
            try { state = JSON.parse(after?.summary ?? '{}'); } catch { state = { truncated: true }; }
            return { ...state, receipt: reply.receipt, verification: reply.verification, verified: reply.verified, snapshotId: after?.id,
              ...(visualTransition ? { visualTransition } : {}) };
          } finally { previousFrame?.fill(0); }
        }
        throw new Error('COMPUTER_INVALID_INPUT');
        })();
        const checked = await turn.complete?.(method, hostResult);
        return checked ?? hostResult;
      };
      const result = await executeComputerProgram(input.code, host, s.programStore ??= Object.create(null), combined, input.timeoutMs);
      const nextAction = checkpoint && awaitingFreshObservation ? computerBatchCheckpointRecovery(checkpoint) : undefined;
      const checkpointDetails = checkpoint ? { checkpoint } : {};
      if (result.status === 'program_error') {
        const hasUnknownDispatch = receipts.some(r => r.dispatch === 'unknown' || r.steps?.some(step => step.dispatch === 'unknown'));
        const recoverableHostError = ['COMPUTER_INVALID_INPUT', 'COMPUTER_STALE_OBSERVATION',
          'COMPUTER_ELEMENT_REF_REQUIRED', 'COMPUTER_BATCH_REOBSERVE_REQUIRED'].includes(result.errorCode);
        const recoverableRuntimeError = result.errorCode === 'COMPUTER_PROGRAM_FAILED'
          && result.scriptError !== 'timeout'
          && result.scriptError !== 'aborted';
        const recoverableScriptError = !combined.aborted && !hasUnknownDispatch && (
          result.scriptError === 'invalid_arguments'
          || (receipts.length === 0 && (recoverableHostError || recoverableRuntimeError))
        );
        if (recoverableScriptError) {
          return {
            ...result,
            sessionId: s.id,
            sessionRetained: true,
            receipts,
            ...checkpointDetails,
            nextAction: receipts.length > 0
              ? 'The computer session remains open with your bound windows and store intact. Correct the reported UI call, inspect completed receipts, start the next exec with a fresh ui.observe({}), and continue only with actions still needed (do not reopen or replay completed inputs).'
              : 'The computer session remains open with your bound windows and store intact. Fix the reported script error, start the next exec with a fresh ui.observe({}), and continue (do not reopen).',
            budget: this.budget(s),
          };
        }
        await this.close(owner);
        return { ...result, sessionId: s.id, receipts, ...checkpointDetails };
      }
      return { ...result, sessionId: s.id, receipts, ...checkpointDetails, ...(nextAction ? { nextAction } : {}), ...attachment, budget: this.budget(s) };
    } catch (error) {
      await this.close(owner);
      throw error;
    } finally { current?.frame?.fill(0); }
  }
  private async executeGoal(owner: string, input: Extract<ComputerUseInput, { op: 'run' }>, signal: AbortSignal,
    diagnostics?: ComputerSessionDiagnostics): Promise<ComputerPublicResult> {
    const startedAt = Date.now();
    const phasesBefore = diagnostics?.snapshot().phaseMs;
    const requestsBefore = diagnostics?.snapshot().counters.modelRequests ?? 0;
    const context: GoalContext = { observationsReused: 0, stabilityObservations: 0, actionsRemaining: input.maxActions ?? 6, nativeMs: { precheckMs: 0, inputMs: 0, postObserveMs: 0 } };
    let actionsExecuted = 0;
    let completionReplanned = false;
    const finish = (result: ComputerPublicResult, stopReason: NonNullable<ComputerPublicResult['run']>['stopReason']) => ({
      ...result, run: { actionsExecuted, modelRequests: (diagnostics?.snapshot().counters.modelRequests ?? 0) - requestsBefore,
        observationsReused: context.observationsReused, stabilityObservations: context.stabilityObservations, nativeMs: context.nativeMs,
        phaseMs: Object.fromEntries(Object.entries(diagnostics?.snapshot().phaseMs ?? {}).map(([key, value]) =>
          [key, value - (phasesBefore?.[key as keyof typeof phasesBefore] ?? 0)])) as ComputerSessionReport['phaseMs'], elapsedMs: Math.max(0, Date.now() - startedAt), stopReason },
    });
    const step = { op: 'step' as const, goal: input.goal, expect: input.expect };
    try {
      while (true) {
        signal.throwIfAborted();
        context.actionsRemaining = (input.maxActions ?? 6) - actionsExecuted;
        let result = await this.executeInput(owner, step, signal, diagnostics, context);
        if (result.receipt?.dispatch === 'completed') actionsExecuted += result.receipt.inputCount ?? 1;
        else actionsExecuted += result.receipt?.steps?.filter(step => step.dispatch === 'completed').length ?? 0;
        if (result.errorCode || result.pending || result.receipt && result.receipt.dispatch !== 'completed') return finish(result, 'handoff');
        if (result.verified) return finish({ ...result, status: 'goal_satisfied' }, 'condition_satisfied');
        if (result.status === 'condition_present') return finish(result, 'condition_present');
        if (!completionReplanned && result.status === 'model_finished' && result.claimedSuccess
          && result.verification?.status === 'not_met' && (result.budget?.modelRequestsRemaining ?? 0) > 0
          && context.actionsRemaining > 0 && Date.now() - startedAt < 120_000) {
          completionReplanned = true;
          context.replanCompletion = true;
          continue;
        }
        if (!result.receipt || result.status !== 'ready') return finish(result, 'handoff');
        const stopReason = actionsExecuted >= (input.maxActions ?? 6) ? 'action_limit' : Date.now() - startedAt >= 120_000 ? 'time_limit' : undefined;
        if (stopReason) return finish({ ...result, status: 'goal_limit', verified: false,
          nextAction: 'The small-goal budget ended without verifying the condition. Inspect the result and remaining requirements before continuing; do not claim success.' }, stopReason);
      }
    } finally {
      // Pixels live only inside this call, never in session history or across Agent turns.
      context.observation?.frame?.fill(0);
      context.observation = undefined;
      this.sessions.get(owner)?.adapter?.reset?.();
    }
  }
  private async executeHcu(
    owner: string,
    input: Extract<ComputerUseInput, { op: 'add_window' | 'switch_window' | 'set_delivery_mode' | 'ax_query' | 'ax_batch' | 'gui_zoom' | 'ocr_read' | 'locate' }>,
    signal: AbortSignal,
    execution?: { toolCallId: string },
  ): Promise<ComputerPublicResult> {
    const s = this.sessions.get(owner);
    if (!s) throw new Error('COMPUTER_OPEN_REQUIRED');
    const config = this.getConfig().computer;
    if (!config.enabled || Date.now() - s.createdAt >= config.maxSessionDurationMs) {
      await this.close(owner);
      throw new Error(config.enabled ? 'COMPUTER_SESSION_BUDGET' : 'COMPUTER_DISABLED');
    }
    const combined = AbortSignal.any([signal, s.controller.signal]);
    if (input.op === 'add_window') {
      const reply = await this.send(s, { op: 'add_window', sessionId: s.id, owner, appRef: input.appRef, prepare: input.prepare, ...(input.windowRef ? { windowRef: input.windowRef } : {}) }, combined);
      return { ...this.present(reply.value), budget: this.budget(s) };
    }
    if (input.op === 'switch_window') {
      const reply = await this.send(s, { op: 'switch_window', sessionId: s.id, owner, targetKey: input.targetKey }, combined);
      return { ...this.present(reply.value), budget: this.budget(s) };
    }
    if (input.op === 'set_delivery_mode') {
      if (input.deliveryMode === 'managed_foreground' && !config.allowManagedForeground) {
        throw new Error('COMPUTER_FOREGROUND_CONTROL_DISABLED');
      }
      const reply = await this.send(s, { op: 'set_delivery_mode', sessionId: s.id, owner, deliveryMode: input.deliveryMode }, combined);
      return { ...this.present(reply.value), budget: this.budget(s) };
    }
    if (input.op === 'ax_query') {
      const reply = await this.send(s, { op: 'ax_query', sessionId: s.id, owner, query: input.query }, combined);
      return { ...this.present(reply.value), budget: this.budget(s) };
    }
    if (input.op === 'ax_batch') {
      return this.dispatchAxBatch(s, input.steps, combined);
    }
    if (input.op === 'gui_zoom') {
      const reply = await this.send(s, { op: 'gui_zoom', sessionId: s.id, owner, region: input.region }, combined);
      try {
        let imageRef: string | undefined;
        if (reply.frame && reply.mimeType && execution?.toolCallId) {
          try { imageRef = retainComputerFrame(owner, execution.toolCallId, reply.frame, reply.mimeType); } catch { /* Non-agent turn */ }
        }
        return {
          ...this.present(reply.value),
          ...(imageRef ? {
            imageRef,
            imageKind: 'region' as const,
            imageRegion: {
              x: Math.round(input.region.x), y: Math.round(input.region.y),
              width: Math.round(input.region.width), height: Math.round(input.region.height),
            },
          } : {}),
          budget: this.budget(s),
        };
      } finally { reply.frame?.fill(0); }
    }
    if (input.op === 'ocr_read') {
      const reply = await this.send(s, { op: 'ocr_read', sessionId: s.id, owner, ...(input.region ? { region: input.region } : {}) }, combined);
      return { ...this.present(reply.value), budget: this.budget(s) };
    }
    const located = await this.locateOnSession(owner, s, input.description, input.region, combined, execution?.toolCallId);
    return {
      status: located.result.status === 'grounded' ? 'ready' : 'observation_required',
      sessionId: s.id,
      located: located.result,
      ...(located.imageRef ? { imageRef: located.imageRef } : {}),
      ...(located.imageKind ? { imageKind: located.imageKind } : {}),
      ...(located.imageRegion ? { imageRegion: located.imageRegion } : {}),
      budget: this.budget(s),
    };
  }
  private async dispatchAxBatch(s: Session, steps: z.infer<typeof ComputerAxBatchStepSchema>[], signal: AbortSignal): Promise<ComputerPublicResult> {
    if (s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
    if (steps.length > this.budget(s).actionsRemaining) throw new Error('COMPUTER_ACTION_BUDGET');
    const status = await this.send(s, { op: 'status', sessionId: s.id, owner: s.owner }, signal);
    if (status.value.status !== 'ready' || !status.value.grantId) {
      throw new Error(status.value.errorCode ?? 'COMPUTER_NOT_READY');
    }
    const actionId = randomUUID();
    s.actions += steps.length;
    const { value } = await this.send(s, {
      op: 'ax_batch', sessionId: s.id, owner: s.owner, actionId,
      generation: status.value.generation, grantId: status.value.grantId, steps,
    }, signal);
    if (value.receipt && value.receipt.actionId !== actionId) throw new Error('COMPUTER_RECEIPT_MISMATCH');
    if (value.status === 'stopped') this.forget(s);
    return { ...this.present(value), ...(value.status !== 'stopped' ? { budget: this.budget(s) } : {}) };
  }
  private async locateOnSession(
    owner: string,
    s: Session,
    description: string,
    region: z.infer<typeof ComputerBoundsSchema> | undefined,
    signal: AbortSignal,
    toolCallId?: string,
  ): Promise<{
    result: GrounderLocateResult;
    imageRef?: string;
    imageKind?: 'region';
    imageRegion?: ComputerScreenshotRegion;
  }> {
    const effective = resolveEffectiveAgentConfigForSession(owner).config;
    const groundingModelRef = effective.models.computerGrounding?.primary;
    const reply = region
      ? await this.send(s, { op: 'gui_zoom', sessionId: s.id, owner, region }, signal)
      : await this.send(s, { op: 'observe', sessionId: s.id, owner }, signal);
    try {
      if (!reply.frame || !reply.mimeType) throw new Error('COMPUTER_FRAME_REQUIRED');
      const width = reply.value.zoom?.width ?? reply.value.observation?.imageWidth;
      const height = reply.value.zoom?.height ?? reply.value.observation?.imageHeight;
      if (!width || !height) throw new Error('COMPUTER_FRAME_REQUIRED');
      const result = await locateVisualElement({
        description,
        image: reply.frame,
        mimeType: reply.mimeType,
        width,
        height,
        region,
        groundingModelRef,
      }, signal);
      let imageRef: string | undefined;
      if (result.status === 'fallback_main_model' && toolCallId) {
        try { imageRef = retainComputerFrame(owner, toolCallId, reply.frame, reply.mimeType); } catch { /* Non-agent turn */ }
      }
      return {
        result,
        ...(imageRef ? {
          imageRef,
          ...(region ? {
            imageKind: 'region' as const,
            imageRegion: {
              x: Math.round(region.x), y: Math.round(region.y),
              width: Math.round(region.width), height: Math.round(region.height),
            },
          } : {}),
        } : {}),
      };
    } finally {
      reply.frame?.fill(0);
    }
  }
  private async executeInput(owner: string, input: Exclude<ComputerUseInput, { op: 'close' | 'report' | 'flows' | 'forget_flow' | 'run' | 'exec' | 'add_window' | 'switch_window' | 'set_delivery_mode' | 'ax_query' | 'ax_batch' | 'gui_zoom' | 'ocr_read' | 'locate' }>, signal: AbortSignal,
    diagnostics?: ComputerSessionDiagnostics, goalContext?: GoalContext, resume?: ReturnType<typeof computerTakeoverResumeTarget>): Promise<ComputerPublicResult> {
    signal.throwIfAborted();
    const config = this.getConfig();
    if (!config.computer.enabled) { await this.close(owner); throw new Error('COMPUTER_DISABLED'); }
    let s = this.sessions.get(owner);
    if (s && !('planner' in s.binding) && s.binding.modelRef.startsWith('xopc-cloud/')) rejectUnbudgetedCloudTransport('computer use');
    if (input.op === 'discover') {
      const endpoint = this.resolveEndpoint(owner, resume?.sourceEndpointId);
      const id = randomUUID();
      const reply = await this.send({ endpointId: endpoint.endpointId, connectionId: endpoint.connectionId, id, sourceEndpointId: resume?.sourceEndpointId },
        { op: 'discover', sessionId: id, owner, query: input.query }, signal);
      reply.frame?.fill(0);
      return this.present(reply.value);
    }
    if (input.op === 'open' && input.deliveryMode === 'managed_foreground' && !config.computer.allowManagedForeground) {
      throw new Error('COMPUTER_FOREGROUND_CONTROL_DISABLED');
    }
    if (input.op === 'open' && !s) {
      const endpoint = this.resolveEndpoint(owner, resume?.sourceEndpointId);
      if (resume && (endpoint.connectionId !== resume.desktopConnectionId || input.prepare || input.windowRef)) {
        throw new Error('COMPUTER_TAKEOVER_TARGET_CHANGED');
      }
      const effective = resolveEffectiveAgentConfigForSession(owner).config;
      let adapter: ComputerStepAdapter | undefined;
      let binding: ComputerModelBinding;
      let serviceLimits: ComputerServiceLimits | undefined;
      const useAgentPlanner = input.planner === 'agent'
        || (input.planner === undefined && !effective.models.computerUse?.primary && hasVisualComputerAgentTurn(owner));
      if (useAgentPlanner) {
        const turn = computerAgentTurn(owner);
        binding = turn.binding;
        turn.cleanup = async () => { await this.close(owner); };
      } else {
      const ref = effective.models.computerUse?.primary;
      if (!ref) throw new Error('COMPUTER_MODEL_REQUIRED');
      const model = resolveModel(ref);
      const profile = computerModelProfile(model);
      if (!profile) throw new Error('COMPUTER_MODEL_CAPABILITY_REQUIRED');
      const apiKey = await getApiKey(model.provider, { agentId: effective.id, appConfig: config });
      if (!apiKey) throw new Error('COMPUTER_MODEL_KEY_MISSING');
      let deployment: { revision: string; origin?: string } | undefined;
      if (model.provider === 'xopc-cloud') {
        rejectUnbudgetedCloudTransport('computer use');
        const response = await fetch(`${model.baseUrl.replace(/\/$/, '')}/models`, { headers: { Authorization: `Bearer ${apiKey}` },
          redirect: 'error', signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000) });
        if (!response.ok) { await response.body?.cancel(); throw new Error('COMPUTER_DEPLOYMENT_UNAVAILABLE'); }
        const body = await readComputerJson(response, 2 * 1024 * 1024) as { data?: Array<{ id: string; xopc?: { computerDeployment?: unknown; computerLimits?: unknown } }> };
        const metadata = body.data?.find(item => item.id === model.id)?.xopc;
        const parsedDeployment = z.object({ revision: z.string().regex(/^[a-f0-9]{64}$/), origin: z.string().url().optional() }).safeParse(metadata?.computerDeployment);
        const parsedLimits = ComputerServiceLimitsSchema.optional().safeParse(metadata?.computerLimits);
        if (!parsedDeployment.success || !parsedLimits.success) throw new Error('COMPUTER_DEPLOYMENT_UNAVAILABLE');
        deployment = parsedDeployment.data; serviceLimits = parsedLimits.data;
      }
      const reasoningModel = model.reasoning === true;
      const defaultMaxOutput = reasoningModel ? 8192 : 2048;
      const thinkingFormat = model.compat && 'thinkingFormat' in model.compat && typeof model.compat.thinkingFormat === 'string'
        ? model.compat.thinkingFormat : undefined;
      adapter = createComputerModelAdapter({
        modelId: model.id, baseUrl: model.baseUrl, api: model.api, apiKey, profile, headers: model.headers,
        deploymentRevision: deployment?.revision,
        maxOutputTokens: Math.min(defaultMaxOutput, model.maxTokens ?? defaultMaxOutput, serviceLimits?.maxOutputTokens ?? defaultMaxOutput),
        ...(reasoningModel ? { reasoning: true } : {}),
        ...(thinkingFormat ? { thinkingFormat } : {}),
      });
      binding = { modelRef: ref, profile, origin: new URL(model.baseUrl).origin, runtimeLocation: 'unknown',
        ...(deployment?.origin ? { upstreamOrigin: deployment.origin } : {}) };
      }
      signal.throwIfAborted();
      s = { id: randomUUID(), owner, appRef: input.appRef, mode: input.mode, prepare: input.prepare, windowRef: input.windowRef, endpointId: endpoint.endpointId, connectionId: endpoint.connectionId, adapter,
        binding, takeoverTargetRef: resume?.targetReference, sourceEndpointId: resume?.sourceEndpointId,
        ...(endpoint.executionAuthority ? { executionScope: { gatewayId: endpoint.executionAuthority.gatewayId, deviceId: endpoint.executionAuthority.deviceId,
          authorizationRevision: endpoint.executionAuthority.authorizationRevision, tool: REMOTE_COMPUTER_CONTROL_TOOL,
          toolRevision: endpoint.tools.find(tool => tool.descriptor.name === REMOTE_COMPUTER_CONTROL_TOOL)?.revision ?? '' } } : {}),
        createdAt: Date.now(), actions: 0, modelRequests: 0, rescues: 0, rescueLimit: config.computer.maxRescuesPerSession,
        controller: new AbortController(), task: new ComputerTaskState(),
        flowCapture: new ComputerFlowCapture(), flowPrincipalId: endpoint.principalId, flowScope: JSON.stringify([effective.id, effective.workspace]),
        diagnostics: diagnostics!, serviceLimits };
      s.diagnostics.bind(s.id);
      s.releaseTarget = this.endpoints.targets.hold(owner, `computer:${s.id}`);
      this.sessions.set(owner, s);
      enterComputerControl(owner, async () => { await this.close(owner); }, {
        takeoverEligible: s.mode === 'control' && 'runId' in s.binding,
      });
    }
    if (!s) throw new Error('COMPUTER_OPEN_REQUIRED');
    signal = signal ? AbortSignal.any([signal, s.controller.signal]) : s.controller.signal;
    if (Date.now() - s.createdAt >= config.computer.maxSessionDurationMs) {
      s.diagnostics.fail(new Error('COMPUTER_SESSION_BUDGET'), 'observe', 'notStarted');
      await this.close(owner); throw new Error('COMPUTER_SESSION_BUDGET');
    }
    let phase: 'observe' | 'model' | 'dispatch' = 'observe';
    s.diagnostics.phase = 'observe';
    try {
      if (input.op === 'open') {
        const expectedAgentPlanner = input.planner === 'agent' || (input.planner === undefined && 'planner' in s.binding);
        if (expectedAgentPlanner !== ('planner' in s.binding) || input.appRef !== s.appRef || input.windowRef !== s.windowRef || input.mode !== s.mode || input.prepare !== s.prepare) throw new Error('COMPUTER_CLOSE_BEFORE_TARGET_CHANGE');
        let reply = await this.send(s, { op: 'open', sessionId: s.id, owner,
          appRef: s.takeoverTargetRef ? `takeover:${s.takeoverTargetRef}` : s.appRef, mode: s.mode, prepare: s.prepare,
          ...(s.windowRef ? { windowRef: s.windowRef } : {}), ...(input.deliveryMode ? { deliveryMode: input.deliveryMode } : {}), model: s.binding }, signal);
        if (reply.value.errorCode) s.diagnostics.fail(new Error(reply.value.errorCode), 'open', 'notStarted');
        try {
          if ((input.inspect || s.takeoverTargetRef) && reply.value.status === 'ready' && !reply.value.errorCode) {
            reply = await this.send(s, { op: 'observe', sessionId: s.id, owner }, signal);
            if (reply.value.errorCode && reply.value.diagnostic) throw new ComputerOperationError(reply.value.diagnostic);
            if (s.takeoverTargetRef && !reply.value.observation) throw new Error('COMPUTER_STALE_OBSERVATION');
          }
          if (reply.value.status === 'stopped') this.forget(s);
          return { ...this.present(reply.value), planner: 'planner' in s.binding ? 'agent' : 'gui', ...(reply.value.status !== 'stopped' ? { budget: this.budget(s) } : {}) };
        } finally { reply.frame?.fill(0); }
      }
      let status: ObservationReply = goalContext?.observation
        ?? await this.send(s, { op: 'status', sessionId: s.id, owner }, signal);
      if (status.value.status === 'pending_authorization') status = await this.send(s, { op: 'settle', sessionId: s.id, owner }, signal);
      if (status.value.status === 'stopped') {
        if (status.value.errorCode) s.diagnostics.fail(new Error(status.value.errorCode), 'observe', 'notStarted');
        this.forget(s); return this.present(status.value);
      }
      if (input.op === 'step' && s.mode === 'observe') throw new Error('COMPUTER_READ_ONLY');
      if (s.pending) {
        if (input.op === 'observe') return this.present(status.value);
        const context = s.pendingContext;
        phase = 'dispatch';
        const result = await this.dispatchAction(s, s.pending, signal, goalContext);
        if (!this.isUndispatchedChange(result) || !context) return result;
        // Approval resumes the original goal, never a replacement supplied while waiting.
        input = { op: 'step', goal: context.goal, expect: context.expectation, flowId: context.flowId };
        this.reserveRescue(s, signal, result.diagnostic);
      } else if (status.value.status !== 'ready') return this.present(status.value);
      // Explicit reuse starts a fresh model decision, never a queued action from a previous call.
      if (input.op === 'step') {
        if (input.flowId || s.lastFlowId) s.adapter?.reset?.();
        s.lastFlowId = input.flowId;
      }
      while (true) {
        signal.throwIfAborted();
        if (Date.now() - s.createdAt >= config.computer.maxSessionDurationMs) throw new Error('COMPUTER_SESSION_BUDGET');
        phase = 'observe';
        const cached = goalContext?.observation;
        if (goalContext) goalContext.observation = undefined;
        const reuse = cached && status.value.status === 'ready' && cached.value.brokerEpoch === status.value.brokerEpoch
          && cached.value.generation === status.value.generation && cached.value.grantId === status.value.grantId
          && cached.value.observation && Date.now() - cached.value.observation.capturedAt >= 0
          && Date.now() - cached.value.observation.capturedAt <= 5000;
        if (cached && !reuse) cached.frame?.fill(0);
        if (reuse) goalContext!.observationsReused++;
        const observed = reuse ? cached : await this.send(s, { op: 'observe', sessionId: s.id, owner }, signal);
        try {
          if (observed.value.diagnostic && observed.value.errorCode) throw new ComputerOperationError(observed.value.diagnostic);
          const verification = await this.verifyExpectation(s, input.expect, observed.value.observation, signal);
          if (input.op === 'observe') s.diagnostics.verify(verification);
          if (input.op === 'observe' && !input.question) return { ...this.present(observed.value), verification, verified: verification?.status === 'satisfied', budget: this.budget(s) };
          if (goalContext && input.op === 'step' && input.expect?.kind === 'text' && verification?.status === 'satisfied') {
            return { ...this.present(observed.value), status: 'condition_present', verified: false,
              verification: { ...verification, preexisting: true }, budget: this.budget(s),
              nextAction: 'This text was already visible before input. Choose a page-specific or selected-state condition; no action was dispatched.' };
          }
          if (input.op === 'step' && input.expect?.kind !== 'text' && verification?.status === 'satisfied') {
            s.diagnostics.verify(verification);
            s.adapter?.reset?.();
            return { status: 'condition_satisfied', sessionId: s.id, verification, verified: true, budget: this.budget(s),
              nextAction: 'Only the supplied condition was verified. No input was dispatched. Check remaining task requirements before reporting completion.' };
          }
          if (input.op === 'step' && s.actions >= config.computer.maxActionsPerSession) throw new Error('COMPUTER_ACTION_BUDGET');
          const o = observed.value.observation;
          const observedFrame = observed.frame;
          const observedMimeType = observed.mimeType;
          if (!o || !observedFrame || !observedMimeType) throw new Error('COMPUTER_FRAME_REQUIRED');
          let flowHint: string | undefined;
          if (input.op === 'step' && input.flowId) {
            const flowId = input.flowId;
            const flow = this.flowStore.list(s.flowScope).find(item => item.id === flowId);
            if (!flow) throw new Error('COMPUTER_FLOW_NOT_FOUND');
            if ((flow.principalId ? flow.principalId !== s.flowPrincipalId : flow.endpointId !== s.endpointId) || flow.appId !== o.target.appId) throw new Error('COMPUTER_FLOW_TARGET_MISMATCH');
            flowHint = computerFlowHint(flow);
          }
          if (goalContext?.replanCompletion) {
            goalContext.replanCompletion = false;
            const recovery = 'The previous completion claim did not satisfy the requested condition. Use this fresh observation to check the actual result and choose the next still-needed action. Do not repeat an already completed change.';
            flowHint = flowHint ? `${flowHint}\n${recovery}` : recovery;
          }
          phase = 'model';
          const predictionInput = input;
          if (!s.adapter) throw new Error('COMPUTER_PLANNER_MISMATCH');
          const interactionOnly = !!goalContext && 'profile' in s.binding && s.binding.profile === 'structured-tools-v1';
          const proposal = await s.diagnostics.measure('model', () => predictComputerStep(s.adapter!, { goal: predictionInput.op === 'observe' ? predictionInput.question! : predictionInput.goal, readOnly: predictionInput.op === 'observe', image: observedFrame, mimeType: observedMimeType,
            interactionOnly,
            width: o.imageWidth, height: o.imageHeight, summary: o.summary, stateDigest: o.stateDigest,
            observationMemory: { notes: s.task.notes, capture: note => s!.task.addNote(note.kind, note.text) },
            maxPlanActions: goalContext?.actionsRemaining, history: s.task.history, expectation: predictionInput.expect, flowHint, onModelRequest: () => {
              if (++s!.modelRequests > config.computer.maxModelRequests) throw new Error('COMPUTER_MODEL_BUDGET');
              s!.diagnostics.count('modelRequests');
            } }, () => {
            s!.diagnostics.count('predictionAttempts');
          }, signal));
          if (proposal.kind === 'answer') return { ...this.present(observed.value), summary: proposal.text, verified: false, verification, budget: this.budget(s) };
          if (input.op === 'observe') throw new Error('COMPUTER_READ_ONLY_MODEL_OUTPUT');
          if (proposal.kind === 'finished') { if (proposal.claimedSuccess) s.diagnostics.count('successClaims'); return { status: 'model_finished', sessionId: s.id, claimedSuccess: proposal.claimedSuccess, verified: false, verification, budget: this.budget(s),
            nextAction: 'The model claim is not proof. Check the requested completion condition using native or artifact evidence before reporting success.' };
          }
          if (proposal.kind === 'takeover') { s.diagnostics.count('takeovers'); return { status: 'takeover', sessionId: s.id, pending: true, budget: this.budget(s), summary: 'The GUI model requests user assistance. Inspect the authorized window locally.' }; }
          const action = groundComputerAction(proposal.action, o);
          if ((action.kind === 'activateSequence' || action.kind === 'batch') && !goalContext) throw new Error('COMPUTER_ACTION_BUDGET');
          const e: ActionEnvelope = { actionId: randomUUID(), sessionId: s.id, observationId: o.id, brokerEpoch: o.brokerEpoch,
            generation: o.generation, grantId: observed.value.grantId!, deadlineAt: Date.now() + 120_000, action };
          s.diagnostics.phase = 'dispatch'; s.task.assertProgress(action, o);
          s.pendingContext = { goal: input.goal, before: o, expectation: input.expect, flowId: input.flowId };
          phase = 'dispatch';
          const result = await this.dispatchAction(s, e, signal, goalContext);
          if (!this.isUndispatchedChange(result)) return result;
          this.reserveRescue(s, signal, result.diagnostic);
        } finally { observed.frame?.fill(0); }
      }
    } catch (error) {
      const failure = signal.aborted || computerDiagnostic(error)
        || (error instanceof Error && /^COMPUTER_[A-Z_0-9]+$/.test(error.message)) ? error
        : new ComputerOperationError({ errorCode: `COMPUTER_${phase.toUpperCase()}_FAILED`, phase, diagnosticId: randomUUID() });
      s.diagnostics.fail(failure, s.diagnostics.phase, undefined, signal.aborted);
      // Never replay an RPC with an unknown delivery outcome.
      await this.close(owner);
      throw failure;
    }
  }
  private isUndispatchedChange(result: ComputerPublicResult): boolean {
    return result.status === 'ready' && result.errorCode === 'COMPUTER_OBSERVATION_CHANGED' && !result.receipt;
  }
  private reserveRescue(s: Session, signal: AbortSignal, diagnostic?: z.infer<typeof ComputerDiagnosticSchema>): void {
    signal.throwIfAborted();
    const limit = Math.min(s.rescueLimit, this.getConfig().computer.maxRescuesPerSession);
    if (s.rescues >= limit) {
      s.diagnostics.count('rescueExhaustions');
      throw diagnostic ? new ComputerOperationError({ ...diagnostic, errorCode: 'COMPUTER_UI_UNSTABLE' }) : new Error('COMPUTER_UI_UNSTABLE');
    }
    s.rescues++;
    s.diagnostics.count('rescueAttempts');
    // Drop queued native batches and continuation state before using a fresh screenshot.
    s.adapter?.reset?.();
  }
  private async dispatchAction(s: Session, envelope: ActionEnvelope, signal?: AbortSignal, goalContext?: GoalContext): Promise<ComputerPublicResult> {
    if (!s.pending) {
      if (s.actions + computerActionInputCount(envelope.action) > this.getConfig().computer.maxActionsPerSession
        || goalContext && computerActionInputCount(envelope.action) > goalContext.actionsRemaining) throw new Error('COMPUTER_ACTION_BUDGET');
      // Reserve once before delivery; resuming the held envelope consumes no extra slot.
      s.actions += computerActionInputCount(envelope.action);
      s.pending = envelope;
      s.diagnostics.propose(envelope.actionId, envelope.action.kind, computerActionInputCount(envelope.action));
    }
    let reply: ObservationReply = await this.send(s, { op: 'act', sessionId: s.id, owner: s.owner, envelope }, signal);
    if (reply.value.status === 'pending_action') {
      reply.frame?.fill(0);
      const settled = await this.send(s, { op: 'settle', sessionId: s.id, owner: s.owner }, signal);
      if (settled.value.status !== 'pending_action' || settled.value.errorCode) reply = settled;
      else reply = await this.send(s, { op: 'act', sessionId: s.id, owner: s.owner, envelope }, signal);
    }
    if (reply.value.receipt && reply.value.receipt.actionId !== envelope.actionId) {
      reply.frame?.fill(0);
      throw new Error('COMPUTER_RECEIPT_MISMATCH');
    }
    if (goalContext && s.adapter?.hasPendingPlan && reply.value.status === 'ready' && !reply.value.errorCode
      && reply.value.receipt?.dispatch === 'completed' && reply.value.observation) {
      // Fast local continuations lack the incidental settling time of a model
      // round trip. Require two equal native snapshots before recording the
      // post-action state used by the remaining conditional plan.
      const receipt = reply.value.receipt;
      const nativeMs = reply.value.nativeMs;
      let stable = false;
      const stability = new ComputerStabilityTracker('post_action', envelope.action.kind);
      try {
        for (let sample = 0; sample < 3; sample++) {
          await delay(100, undefined, { signal });
          const next = await this.send(s, { op: 'observe', sessionId: s.id, owner: s.owner }, signal);
          goalContext.stabilityObservations++;
          const previous = reply;
          reply = { ...next, value: { ...next.value, receipt, nativeMs } };
          if (reply.value.diagnostic?.stability) {
            reply.value.diagnostic = { ...reply.value.diagnostic, stability: { ...reply.value.diagnostic.stability,
              stage: 'post_action', action: envelope.action.kind } };
          }
          previous.frame?.fill(0);
          if (previous.value.brokerEpoch !== next.value.brokerEpoch || previous.value.generation !== next.value.generation
            || previous.value.grantId !== next.value.grantId) { reply.value.errorCode = 'COMPUTER_GRANT_REVOKED'; break; }
          const a = previous.value.observation, b = next.value.observation;
          if (a && b) stability.compare(a, b);
          stable = next.value.status === 'ready' && !next.value.errorCode && !!a && !!b
            && previous.value.brokerEpoch === next.value.brokerEpoch && previous.value.generation === next.value.generation
            && previous.value.grantId === next.value.grantId && a.stateDigest === b.stateDigest
            && JSON.stringify(a.target) === JSON.stringify(b.target);
          if (stable || next.value.status !== 'ready' || next.value.errorCode) break;
        }
        if (!stable && !reply.value.errorCode) {
          reply.value.errorCode = 'COMPUTER_UI_UNSTABLE';
          reply.value.diagnostic = stability.diagnostic('COMPUTER_UI_UNSTABLE', 4);
        }
      } catch (error) {
        // The input is known completed even if subsequent observation fails.
        // Keep its receipt; never turn a failed capture into a replay request.
        reply.frame?.fill(0);
        const diagnostic = computerDiagnostic(error);
        reply = { value: { ...reply.value, receipt,
          errorCode: signal?.aborted ? 'COMPUTER_OPERATION_ABORTED' : diagnostic?.errorCode ?? 'COMPUTER_POST_ACTION_OBSERVATION_FAILED',
          ...(diagnostic ? { diagnostic: { ...diagnostic, ...(diagnostic.stability ? { stability: {
            ...diagnostic.stability, stage: 'post_action' as const, action: envelope.action.kind,
          } } : {}) } } : {}),
        } };
      }
    }
    if (goalContext && reply.value.receipt?.dispatch === 'completed' && reply.value.nativeMs) {
      for (const key of ['precheckMs', 'inputMs', 'postObserveMs'] as const) goalContext.nativeMs[key] += reply.value.nativeMs[key];
    }
    if (reply.value.status !== 'pending_action') s.pending = undefined;
    if (goalContext && reply.value.status === 'ready' && !reply.value.errorCode && reply.value.receipt?.dispatch === 'completed'
      && reply.frame && reply.mimeType && reply.value.observation) {
      goalContext.observation?.frame?.fill(0);
      goalContext.observation = reply;
    } else reply.frame?.fill(0);
    if (reply.value.status === 'ready' && reply.value.errorCode === 'COMPUTER_OBSERVATION_CHANGED' && !reply.value.receipt) {
      s.diagnostics.discard();
      s.actions -= computerActionInputCount(envelope.action); s.pendingContext = undefined;
      return { ...this.present(reply.value), budget: this.budget(s) };
    }
    const context = s.pendingContext;
    const verification = await this.verifyExpectation(s, context?.expectation, reply.value.observation, signal, context?.before);
    if (verification?.status === 'satisfied' && context?.priorVerification?.status === 'satisfied') verification.preexisting = true;
    if (reply.value.receipt) s.diagnostics.record(reply.value.receipt, context?.before, reply.value.observation, verification);
    const failureCode = reply.value.errorCode ?? (reply.value.receipt?.dispatch === 'unknown' || reply.value.receipt?.dispatch === 'started'
      ? reply.value.receipt.errorCode ?? 'COMPUTER_NATIVE_ACTION_FAILED' : undefined);
    if (failureCode) s.diagnostics.fail(reply.value.diagnostic ? new ComputerOperationError(reply.value.diagnostic) : new Error(failureCode), 'dispatch', reply.value.receipt?.dispatch ?? 'notStarted');
    if (context && reply.value.receipt) {
      s.task.record(context.goal, envelope.action, context.before, reply.value.receipt, reply.value.observation, verification);
      s.flowCapture.record(envelope.action, context.before, reply.value.receipt, reply.value.observation, context.expectation, verification);
    }
    if (signal?.aborted) { reply.frame?.fill(0); signal.throwIfAborted(); }
    if (!s.pending) s.pendingContext = undefined;
    if (reply.value.status === 'stopped') this.forget(s);
    return { ...this.present(reply.value), verification, verified: verification?.status === 'satisfied' && !verification.preexisting,
      ...(verification?.preexisting ? { nextAction: 'The expected condition was already satisfied before this action. Observe a result attributable to the action before claiming a change.' } : {}),
      ...(reply.value.status !== 'stopped' ? { budget: this.budget(s) } : {}) };
  }
  private async verifyExpectation(s: Session, expectation: ComputerExpectation | undefined,
    observation: ComputerObservation | undefined, signal?: AbortSignal, before?: ComputerObservation) {
    const compact = verifyComputerExpectation(expectation, observation, before);
    if (!observation || (expectation?.kind !== 'fieldRef' && (expectation?.kind !== 'selected' || compact?.status !== 'unavailable'))) {
      return compact;
    }
    const query = expectation.kind === 'fieldRef' ? { ref: expectation.ref, onlyVisible: true, maxResults: 2 }
      : { labelContains: expectation.label, onlyVisible: true, maxResults: 256 };
    const { value } = await this.send(s, { op: 'ax_query', sessionId: s.id, owner: s.owner,
      query }, signal).catch(() => ({ value: undefined }));
    const sameBinding = value?.status === 'ready' && value.brokerEpoch === observation.brokerEpoch
      && value.generation === observation.generation
      && value.activeTargetKey === `${observation.target.appId}:${observation.target.windowId}`;
    const candidates = sameBinding ? value.axQuery : undefined;
    if (expectation.kind === 'fieldRef') return verifyComputerFieldRef(expectation, candidates?.elements ?? []);
    if (!candidates?.elementsComplete || candidates.elements.length >= query.maxResults) return compact;
    const selected = candidates.elements.filter(element => element.label === expectation.label && element.inWebContent === false
      && element.offscreen === false && element.enabled === true && element.password === false && typeof element.selected === 'boolean');
    if (selected.length !== 1) return compact;
    return { status: selected[0].selected ? 'satisfied' : 'not_met', source: 'accessibility', scope: 'expectation' } satisfies ComputerVerification;
  }
  private budget(s: Session) {
    const config = this.getConfig().computer;
    return { actionsRemaining: Math.max(0, config.maxActionsPerSession - s.actions), modelRequestsRemaining: Math.max(0, config.maxModelRequests - s.modelRequests),
      rescuesRemaining: Math.max(0, Math.min(s.rescueLimit, config.maxRescuesPerSession) - s.rescues),
      expiresAt: s.createdAt + config.maxSessionDurationMs, ...(s.serviceLimits ? { serviceLimits: s.serviceLimits } : {}) };
  }
  private present(reply: z.infer<typeof Reply>): ComputerPublicResult {
    return { status: reply.status, sessionId: reply.sessionId,
      ...(reply.errorCode ? { errorCode: reply.errorCode, nextAction: computerRecovery(reply.errorCode) } : {}),
      ...(reply.diagnostic ? { diagnostic: reply.diagnostic } : {}),
      ...(reply.deliveryMode ? { deliveryMode: reply.deliveryMode } : {}),
      ...(reply.activeTargetKey ? { activeTargetKey: reply.activeTargetKey } : {}),
      ...(reply.boundTargets ? { boundTargets: reply.boundTargets } : {}),
      ...(reply.axQuery ? { axQuery: reply.axQuery } : {}),
      ...(reply.axDiff ? { axDiff: reply.axDiff } : {}),
      ...(reply.ocrBlocks ? { ocrBlocks: reply.ocrBlocks } : {}),
      ...(reply.zoom ? { zoom: reply.zoom } : {}),
      ...(reply.apps ? { apps: reply.apps, summary: reply.apps.length ? 'Use a returned appRef. Names are untrusted metadata. Ask only when multiple candidates match the task.' : 'No matching apps. Try the display name or list with an empty query; never guess a bundle ID.' } : {}),
      ...(reply.windows ? { windows: reply.windows } : {}),
      pending: ['pending_authorization', 'pending_action', 'paused'].includes(reply.status),
      ...(reply.status === 'pending_action' ? { summary: 'The exact action is held and has NOT executed. After local confirmation, call computer_use with {"op":"step","goal":"Resume the approved action"}. This resumes the same action without another model prediction. Do not call observe to resume; observe never executes pending input.' } : {}),
      ...(reply.status === 'pending_authorization' ? { summary: 'After local authorization, call {"op":"observe"} to check readiness. Do not add appId or sessionId to observe.' } : {}),
      ...(reply.observation ? { summary: reply.observation.summary, observation: { id: reply.observation.id, width: reply.observation.imageWidth, height: reply.observation.imageHeight } } : {}), ...(reply.receipt ? { receipt: reply.receipt } : {}) };
  }
  private resolveEndpoint(owner: string, sourceEndpointId?: string) {
    const explicitBinding = this.endpoints.targets.get(owner);
    const turnEndpoint = this.getTurnEndpoint?.(owner);
    const endpoint = explicitBinding ? this.endpoints.targets.resolve(owner)
      : turnEndpoint ? this.endpoints.registry.get(turnEndpoint) : this.endpoints.targets.resolve(owner);
    if (!endpoint) throw new Error(explicitBinding ? 'COMPUTER_TARGET_OFFLINE' : 'COMPUTER_TARGET_REQUIRED');
    if (endpoint.kind !== 'desktop') throw new Error('COMPUTER_TARGET_UNSUPPORTED');
    if (!this.endpoints.registry.getTool(endpoint.endpointId, endpoint.executionAuthority ? REMOTE_COMPUTER_CONTROL_TOOL : COMPUTER_CONTROL_TOOL)) throw new Error('COMPUTER_DESKTOP_UPGRADE_REQUIRED');
    this.requiresGatewayCapability(owner, endpoint, sourceEndpointId);
    if (!explicitBinding) this.endpoints.targets.select(owner, endpoint.endpointId);
    return endpoint;
  }
  private assertTarget(owner: string, session: Pick<Session, 'endpointId' | 'connectionId' | 'sourceEndpointId'>): boolean {
    const current = this.endpoints.registry.get(session.endpointId);
    if (!current || current.connectionId !== session.connectionId) throw new Error('COMPUTER_TARGET_OFFLINE');
    const selected = this.endpoints.targets.resolve(owner);
    if (!selected || selected.endpointId !== session.endpointId || selected.connectionId !== session.connectionId) throw new Error('COMPUTER_TARGET_SCOPE_CHANGED');
    return this.requiresGatewayCapability(owner, current, session.sourceEndpointId);
  }
  private requiresGatewayCapability(owner: string, endpoint: EndpointConnectionSnapshot, sourceEndpointId?: string): boolean {
    const selected = this.endpoints.targets.get(owner)?.capabilityTool;
    if (selected && selected !== COMPUTER_CONTROL_TOOL) throw new Error('COMPUTER_TARGET_SCOPE_CHANGED');
    if (endpoint.executionAuthority) return false;
    const source = sourceEndpointId ?? this.getTurnEndpoint?.(owner);
    const remote = Boolean(selected) || source !== endpoint.endpointId
      && (!source || this.endpoints.registry.get(source)?.principalId !== endpoint.principalId);
    if (remote && !deviceCapabilityAllowed(endpoint, COMPUTER_CONTROL_TOOL)) {
      throw new Error('COMPUTER_GATEWAY_CAPABILITY_REQUIRED');
    }
    return remote;
  }
  private async send(s: Pick<Session, 'endpointId' | 'connectionId' | 'id'> & Partial<Pick<Session, 'diagnostics' | 'sourceEndpointId'>>, command: ComputerCommand, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const current = this.endpoints.registry.get(s.endpointId);
    if (!current || current.connectionId !== s.connectionId) throw new Error('COMPUTER_TARGET_OFFLINE');
    const gatewayCapability = command.op !== 'release' && this.assertTarget(command.owner, s);
    const invoke = () => invokeComputerCommand(this.endpoints, s.endpointId, command, signal, gatewayCapability);
    const phase = command.op === 'open' ? 'open' : command.op === 'act' ? 'dispatch' : command.op === 'observe' ? 'observe' : command.op === 'release' ? 'release' : undefined;
    if (command.op === 'observe') s.diagnostics?.count('observations');
    const startedAt = performance.now();
    const reply = s.diagnostics && phase ? await s.diagnostics.measure(phase, invoke) : await invoke();
    const endpointRoundTripMs = performance.now() - startedAt;
    const file = reply.content.find((item) => item.type === 'file');
    let frame: Uint8Array | undefined;
    if (file?.type === 'file' && reply.invocationId) frame = this.endpoints.uploads.takeComputerFrame(file.fileId, reply.invocationId);
    try {
      signal?.throwIfAborted();
      const json = reply.content.find((item) => item.type === 'json');
      const value = Reply.parse(json?.type === 'json' ? json.value : undefined);
      if (value.sessionId !== s.id) throw new Error('COMPUTER_SESSION_MISMATCH');
      if (command.op === 'act' && value.receipt?.actionId === command.envelope.actionId && (value.nativeMs || value.transportTiming)) {
        s.diagnostics?.timing({ actionId: value.receipt.actionId, kind: command.envelope.action.kind, nativeMs: value.nativeMs,
          transport: value.transportTiming, endpointRoundTripMs });
      }
      if ((file && !frame) || (value.observation && !frame && !value.errorCode)) throw new Error('COMPUTER_FRAME_HANDOFF_FAILED');
      if (frame && (!value.observation && !value.zoom || !['observe', 'act', 'gui_zoom'].includes(command.op))) throw new Error('COMPUTER_UNEXPECTED_FRAME');
      return { value, frame, mimeType: file?.type === 'file' ? file.mimeType as 'image/png' | 'image/jpeg' : undefined };
    } catch (error) { frame?.fill(0); throw error; }
  }
  private forget(s: Session): void {
    if (this.sessions.get(s.owner) !== s) return;
    this.sessions.delete(s.owner); leaveComputerControl(s.owner); s.releaseTarget?.();
    s.diagnostics.finish(true); this.retainReport(s.owner, s.diagnostics);
    clearComputerFrames(s.owner); s.programStore = undefined;
    s.task.clear(); s.pendingContext = undefined; s.controller.abort();
  }
  async close(owner: string): Promise<boolean> {
    this.operations.get(owner)?.abort();
    clearComputerFrames(owner);
    const s = this.sessions.get(owner); if (!s) return true;
    if (this.verifiedRemoteStop(s)) { this.forget(s); return true; }
    s.programStore = undefined;
    s.task.clear(); s.pendingContext = undefined;
    s.controller.abort();
    try {
      const reply = await this.send(s, { op: 'release', sessionId: s.id, owner }, AbortSignal.timeout(5000));
      if (reply.value.status === 'stopped') { this.forget(s); return true; }
    } catch (error) {
      if (error instanceof Error && error.message === 'COMPUTER_SESSION_NOT_FOUND') { this.forget(s); return true; }
      // Only independently recorded native stop review can release stale remote admission metadata.
      if (this.verifiedRemoteStop(s)) { this.forget(s); return true; }
      // Retain the admission gate until desktop revocation is confirmed.
    }
    s.diagnostics.fail(new Error('COMPUTER_RELEASE_UNCONFIRMED'), 'release', 'unknown');
    s.diagnostics.finish(false);
    return false;
  }
  private verifiedRemoteStop(session: Session): boolean {
    if (!session.executionScope) return false;
    try { return hasVerifiedDesktopExecutionStop(session.executionScope) || hasReviewedDesktopExecutionStop(session.executionScope); }
    catch { return false; }
  }
  getReport(owner: string): ComputerSessionReport | undefined {
    this.pruneReports();
    return (this.sessions.get(owner)?.diagnostics ?? this.openingReports.get(owner) ?? this.reports.get(owner)?.diagnostics)?.snapshot();
  }
  private retainReport(owner: string, diagnostics: ComputerSessionDiagnostics): void {
    this.pruneReports();
    const previous = this.reports.get(owner);
    this.reports.delete(owner);
    this.reports.set(owner, { diagnostics, expiresAt: Date.now() + 30 * 60_000 });
    while (this.reports.size > 32) this.reports.delete(this.reports.keys().next().value!);
    if (previous?.diagnostics !== diagnostics) {
      const report = diagnostics.snapshot();
      log.info({ reportId: report.reportId, conversationId: owner, sessionId: report.sessionId,
        status: report.status, durationMs: report.durationMs, counters: report.counters, failure: report.failure }, 'Computer session diagnostics retained');
    }
  }
  private pruneReports(): void {
    for (const [owner, report] of this.reports) if (report.expiresAt <= Date.now()) this.reports.delete(owner);
  }
  async shutdown(): Promise<void> { await Promise.all([...new Set([...this.sessions.keys(), ...this.operations.keys()])].map((owner) => this.close(owner))); }
}
