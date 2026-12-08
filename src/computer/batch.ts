import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { ComputerPrimitiveActionSchema, type ComputerDeliveryMode, type ComputerPrimitiveAction, type ComputerReceipt } from '@xopcai/computer-control-contract';
import { ComputerExpectationSchema, type ComputerExpectation, type ComputerVerification } from './task-state.js';
import type { ComputerBatchCheckpoint } from './diagnostics.js';
import type { ComputerProgramHost } from './program-runtime.js';
import { parseComputerProgramArguments } from './program-arguments.js';

const Target = z.object({ role: z.string().min(1).max(100), label: z.string().max(300) }).strict();
const RefTargets = new Set<ComputerPrimitiveAction['kind']>(['activate', 'showMenu', 'setValue']);
const PointTargets = new Set<ComputerPrimitiveAction['kind']>(['click', 'scroll', 'typeText']);
const PlannedAction = z.union(ComputerPrimitiveActionSchema.options.map(option => RefTargets.has(option.shape.kind.value)
  ? option.extend({ ref: z.string().min(1).max(200).optional() }) : option));
export const ComputerBatchSchema = z.object({
  snapshotId: z.string().min(1).max(200),
  steps: z.array(z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('action'), action: PlannedAction, target: Target.optional() }).strict().superRefine(({ action, target }, context) => {
      if (target && !RefTargets.has(action.kind) && !PointTargets.has(action.kind)) {
        context.addIssue({ code: 'custom', path: ['target'], message: 'This action does not accept a target' });
      }
      if (!target && RefTargets.has(action.kind) && !('ref' in action && action.ref)) {
        context.addIssue({ code: 'custom', path: ['action', 'ref'], message: 'A ref or target is required' });
      }
    }),
    z.object({ kind: z.literal('observe'), expect: ComputerExpectationSchema.optional(),
      timeoutMs: z.number().int().min(0).max(5000).optional(), visual: z.boolean().optional() }).strict(),
  ])).min(1).max(24),
}).strict();
type State = Record<string, unknown> & { snapshotId: string };

export function computerBatchCheckpointRecovery(checkpoint: ComputerBatchCheckpoint): string | undefined {
  if (checkpoint.condition === 'satisfied') return;
  const evidence = checkpoint.condition === 'unavailable'
    ? 'The accessibility observation could not verify the expected state.'
    : checkpoint.observationChanged === false && checkpoint.deliveryMode === 'background'
      ? 'The background window remained unchanged and the expected state was not observed.'
      : 'The expected state was not observed.';
  const dispatch = checkpoint.dispatch === 'completed' ? 'The preceding inputs were dispatched. ' : '';
  return dispatch + evidence + ' Observe the current target again and inspect its state before deciding on any further input.';
}

/** Checkpoints delimit native dispatches; a failed condition never starts the next segment. */
export async function executeComputerBatch(raw: unknown, host: ComputerProgramHost, options: {
  remainingInputs: number; signal: AbortSignal;
  state(snapshotId: string): State;
  verify(expect: ComputerExpectation): ComputerVerification | undefined | Promise<ComputerVerification | undefined>;
  observation?(): { stateDigest?: string; deliveryMode?: ComputerDeliveryMode };
  checkpoint?(value: ComputerBatchCheckpoint, verification?: ComputerVerification): void;
}) {
  const input = parseComputerProgramArguments('batch', ComputerBatchSchema, raw);
  if (input.steps.filter(step => step.kind === 'action').length > options.remainingInputs) throw new Error('COMPUTER_ACTION_BUDGET');
  let state = options.state(input.snapshotId);
  let afterCheckpoint = false;
  let queued: ComputerPrimitiveAction[] = [];
  const receipts: ComputerReceipt[] = [];
  const finish = (status: string, nextStep: number, verification?: ComputerVerification, checkpoint?: ComputerBatchCheckpoint) => {
    const nextAction = checkpoint && computerBatchCheckpointRecovery(checkpoint);
    return { ...state, status, nextStep, receipts, ...(verification ? { verification } : {}),
      ...(checkpoint ? { checkpoint } : {}), ...(nextAction ? { nextAction } : {}) };
  };
  const flush = async () => {
    if (!queued.length) return;
    const applied = await host('act', { snapshotId: state.snapshotId, action: { kind: 'batch', actions: queued } }, options.signal) as State & { receipt?: ComputerReceipt };
    state = applied;
    if (applied.receipt) receipts.push(applied.receipt);
    queued = [];
    return applied.receipt;
  };
  for (const [index, step] of input.steps.entries()) {
    options.signal.throwIfAborted();
    if (step.kind === 'action') {
      let action = step.action;
      if (step.target) {
        const element = await host('resolve', { snapshotId: state.snapshotId, ...step.target }, options.signal) as Record<string, unknown>;
        if (RefTargets.has(action.kind)) action = { ...action, ref: element.ref } as typeof action;
        else {
          const bounds = z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().positive(), height: z.number().positive() }).parse(element.bounds);
          action = { ...action, point: { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } } as typeof action;
        }
      } else if (afterCheckpoint && ('ref' in action || ['activate', 'showMenu', 'setValue', 'click', 'scroll', 'typeText', 'drag'].includes(action.kind))) {
        throw new Error('COMPUTER_ELEMENT_REF_REQUIRED');
      }
      queued.push(ComputerPrimitiveActionSchema.parse(action));
      continue;
    }
    const baseline = step.expect && queued.length ? (await options.verify(step.expect))?.status : undefined;
    const before = step.expect && queued.length ? options.observation?.() : undefined;
    const receipt = await flush();
    let verification: ComputerVerification | undefined;
    let checkpoint: ComputerBatchCheckpoint | undefined;
    if (step.expect) {
      const deadline = Date.now() + (step.timeoutMs ?? 2000);
      let samples = 0;
      for (;;) {
        samples++;
        verification = await options.verify(step.expect);
        if (verification?.status === 'satisfied' || samples >= 20 || Date.now() >= deadline) break;
        // Only an unmet condition waits. Already-ready results have no sleep or extra capture.
        await delay(Math.min(25 * 2 ** Math.min(samples - 1, 3), 200, Math.max(0, deadline - Date.now())), undefined, { signal: options.signal });
        state = await host('observe', {}, options.signal) as State;
      }
      if (verification?.status === 'satisfied' && baseline === 'satisfied') verification = { ...verification, preexisting: true };
      const after = options.observation?.();
      checkpoint = { step: index, condition: verification?.status ?? 'unavailable', samples,
        ...(baseline ? { beforeCondition: baseline } : {}),
        ...(after?.deliveryMode ? { deliveryMode: after.deliveryMode } : {}),
        ...(before?.stateDigest && after?.stateDigest ? { observationChanged: before.stateDigest !== after.stateDigest } : {}),
        ...(receipt ? { dispatch: receipt.dispatch, inputCount: receipt.inputCount ?? 1 } : {}) };
      options.checkpoint?.(checkpoint, verification);
      if (checkpoint.condition !== 'satisfied') return finish('condition_not_met', index, verification, checkpoint);
    }
    if (step.visual) await host('emitScreenshot', { snapshotId: state.snapshotId }, options.signal);
    if ((!step.expect || step.visual) && index < input.steps.length - 1) return finish('observation_required', index + 1, verification, checkpoint);
    afterCheckpoint = true;
    if (index === input.steps.length - 1) return finish('batch_completed', index + 1, verification, checkpoint);
  }
  await flush();
  return finish('batch_completed', input.steps.length);
}
