import { randomUUID } from 'node:crypto';

import { currentDeviceExecutionActor, recordDeviceExecutionActor } from '../endpoint-tools/execution-actor.js';
import { isXopcDatabaseOpen } from '../storage/sqlite/connection.js';
import { DurableState } from '../storage/sqlite/durable-state.js';
import {
  findSessionInputByRunId,
  getSessionInputById,
  insertSessionInput,
  type SessionInput,
} from '../storage/sqlite/session-input-repository.js';
import { readCurrentTranscriptId } from '../storage/sqlite/session-instance-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../storage/sqlite/transaction.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';

export const COMPUTER_ASSISTANCE_INPUT_PREFIX = 'computer-assistance:';

export function isComputerAssistanceInputId(id: unknown): id is string {
  return typeof id === 'string' && id.startsWith(COMPUTER_ASSISTANCE_INPUT_PREFIX);
}

export interface ComputerAssistanceBinding {
  conversationId: string;
  originRunId: string;
  computerSessionId: string;
  desktopConnectionId: string;
  deviceId: string;
  targetReference: string;
}

type ComputerAssistance = ComputerAssistanceBinding & {
  id: string;
  transcriptId: string;
  objectiveInputId: string;
  sourceEndpointId?: string;
  taskRunId?: string;
} & (
  | { status: 'waiting' | 'paused' }
  | { status: 'cancelled' }
  | { status: 'queued' | 'resuming' | 'completed' | 'failed'; resumeInputId: string; resumeRunId?: string }
);

const waits = new DurableState<ComputerAssistance>('computer.assistance');

function markTaskWaiting(wait: ComputerAssistance): void {
  if (!wait.taskRunId) return;
  const runs = new TaskRunRepository();
  const run = runs.get(wait.taskRunId);
  if (run?.status !== 'running') return;
  if (!runs.listActiveWaits(run.taskId).some(item => item.taskRunId === run.id && item.condition.computerAssistanceId === wait.id)) {
    runs.createWait({
      taskId: run.taskId,
      taskRunId: run.id,
      kind: 'user_input',
      reason: 'Desktop requires manual operation',
      condition: { computerAssistanceId: wait.id, computerSessionId: wait.computerSessionId },
    });
  }
  runs.setStatus({ runId: run.id, expectedVersion: run.version, from: ['running'], to: 'waiting', actor: { kind: 'system' } });
}

function cancelTaskWaiting(wait: ComputerAssistance): void {
  if (!wait.taskRunId || !['waiting', 'paused', 'queued', 'resuming'].includes(wait.status)) return;
  const runs = new TaskRunRepository();
  const run = runs.get(wait.taskRunId);
  if (!run || !['queued', 'running', 'waiting', 'verifying'].includes(run.status)) return;
  for (const item of runs.listActiveWaits(run.taskId)) {
    if (item.condition.computerAssistanceId === wait.id) {
      runs.resolveWait({ waitId: item.id, actor: { kind: 'user' }, resolution: { cancelled: true } });
    }
  }
  runs.finalize({
    runId: run.id,
    expectedVersion: run.version,
    actor: { kind: 'user' },
    terminalCode: 'cancelled_by_user',
    receipt: {
      status: 'cancelled',
      summary: 'Desktop takeover ended without resuming',
      changes: [],
      evidence: [],
      verification: { status: 'unverified', checks: [] },
      remainingWork: [],
      needsUser: false,
      completionVerdict: 'not_achieved',
    },
  });
}

export function getComputerAssistance(conversationId: string): ComputerAssistance | undefined {
  if (!isXopcDatabaseOpen()) return undefined;
  const wait = waits.get(conversationId);
  return wait && wait.transcriptId === readCurrentTranscriptId(getSqliteDatabase(), conversationId) ? wait : undefined;
}

/** Called at the authorized Agent suspension boundary. The reference is opaque to Gateway and models. */
export function beginComputerAssistance(binding: ComputerAssistanceBinding): ComputerAssistance {
  return runSqliteWriteTransaction(() => {
    const { conversationId, originRunId } = binding;
    const existing = getComputerAssistance(conversationId);
    if (existing?.status === 'waiting' && existing.originRunId === originRunId
      && existing.computerSessionId === binding.computerSessionId && existing.deviceId === binding.deviceId
      && existing.desktopConnectionId === binding.desktopConnectionId && existing.targetReference === binding.targetReference) return existing;
    const supersedingResume = (existing?.status === 'resuming' && existing.resumeRunId === originRunId)
      || existing?.status === 'paused';
    if (existing && !supersedingResume && ['waiting', 'queued', 'resuming'].includes(existing.status)) {
      throw new Error('COMPUTER_ASSISTANCE_BUSY');
    }
    const transcriptId = readCurrentTranscriptId(getSqliteDatabase(), conversationId);
    const objective = findSessionInputByRunId(conversationId, originRunId);
    if (!transcriptId || objective?.status !== 'running') throw new Error('COMPUTER_ASSISTANCE_RUN_CHANGED');
    const objectiveInputId = supersedingResume ? existing.objectiveInputId : objective.id;
    const sourceEndpointId = objective.origin.type === 'endpoint'
      ? objective.origin.endpointId
      : supersedingResume ? existing.sourceEndpointId : undefined;
    const wait: ComputerAssistance = {
      ...binding,
      transcriptId,
      objectiveInputId,
      id: randomUUID(),
      status: 'waiting',
      ...(sourceEndpointId ? { sourceEndpointId } : {}),
      ...(objective.taskRunId ? { taskRunId: objective.taskRunId } : {}),
    };
    markTaskWaiting(wait);
    waits.set(conversationId, wait);
    return wait;
  });
}

export function isComputerAssistanceSuspended(conversationId: string, runId: string): boolean {
  const wait = getComputerAssistance(conversationId);
  return wait?.originRunId === runId && ['waiting', 'paused', 'queued', 'resuming'].includes(wait.status);
}

export function computerTakeoverSuspension({ conversationId, runId, assistanceId }: {
  conversationId: string; runId: string; assistanceId: string;
}): 'pending' | 'suspended' | 'ended' {
  const wait = getComputerAssistance(conversationId);
  if (wait?.status !== 'waiting' || wait.id !== assistanceId || wait.originRunId !== runId) return 'ended';
  const origin = findSessionInputByRunId(conversationId, runId) ?? getSessionInputById(conversationId, wait.objectiveInputId);
  if (origin?.status === 'running') return 'pending';
  return origin?.status === 'suspended' ? 'suspended' : 'ended';
}

export function computerTakeoverResumeTarget(conversationId: string, runId?: string): (ComputerAssistanceBinding & { sourceEndpointId?: string }) | undefined {
  const wait = getComputerAssistance(conversationId);
  if (runId && wait?.status === 'resuming' && wait.resumeRunId === runId) return wait;
}

/** Consumes a release confirmation from the bound desktop after an explicit user return. */
export function queueComputerAssistanceResume(input: {
  conversationId: string;
  assistanceId: string;
  deviceId: string;
  desktopConnectionId: string;
  targetReference: string;
}): string {
  return runSqliteWriteTransaction(() => {
    const wait = getComputerAssistance(input.conversationId);
    if (!wait || wait.status === 'cancelled' || wait.id !== input.assistanceId || wait.deviceId !== input.deviceId
      || wait.desktopConnectionId !== input.desktopConnectionId || wait.targetReference !== input.targetReference) {
      throw new Error('COMPUTER_ASSISTANCE_CHANGED');
    }
    if ('resumeInputId' in wait) return wait.resumeInputId;
    const objective = getSessionInputById(wait.conversationId, wait.objectiveInputId);
    const suspendedInput = findSessionInputByRunId(wait.conversationId, wait.originRunId) ?? objective;
    if (!objective || suspendedInput?.status !== 'suspended') throw new Error('COMPUTER_ASSISTANCE_NOT_SUSPENDED');
    const resume = insertSessionInput({
      id: randomUUID(),
      conversationId: wait.conversationId,
      expectedTranscriptId: wait.transcriptId,
      clientMessageId: COMPUTER_ASSISTANCE_INPUT_PREFIX + wait.id,
      requestedDelivery: 'next',
      effectiveDelivery: 'next',
      status: 'queued',
      content: 'The user handed back control of the Computer Use window. Open it using computer_use with appRef "resume", prepare false and inspect true. Re-observe the authorized window before taking an action, then continue the original task. Original user request:\n' + objective.content,
      origin: { type: 'system', source: 'internal' },
      thinking: objective.thinking,
      taskRunId: objective.taskRunId,
      contextRefs: objective.contextRefs,
      contextSnapshots: objective.contextSnapshots,
    });
    if (resume.status !== 'queued' || resume.origin.type !== 'system' || resume.origin.source !== 'internal') {
      throw new Error('COMPUTER_ASSISTANCE_INPUT_CONFLICT');
    }
    const actor = currentDeviceExecutionActor(wait.conversationId, wait.originRunId);
    if (actor) recordDeviceExecutionActor(wait.conversationId, resume.clientMessageId, actor);
    waits.set(wait.conversationId, { ...wait, status: 'queued', resumeInputId: resume.id });
    return resume.id;
  });
}

export function consumeComputerAssistanceResume(input: SessionInput): boolean {
  if (!isComputerAssistanceInputId(input.clientMessageId)) return true;
  if (input.origin.type !== 'system' || input.origin.source !== 'internal') return false;
  return runSqliteWriteTransaction(() => {
    const wait = getComputerAssistance(input.conversationId);
    if (wait?.status !== 'queued' || wait.resumeInputId !== input.id || !input.runId
      || input.clientMessageId !== COMPUTER_ASSISTANCE_INPUT_PREFIX + wait.id) return false;
    if (wait.taskRunId) {
      const runs = new TaskRunRepository();
      const run = runs.get(wait.taskRunId);
      if (!run || run.status !== 'waiting') return false;
      const active = runs.listActiveWaits(run.taskId).filter(item => item.taskRunId === run.id);
      if (active.some(item => item.condition.computerAssistanceId !== wait.id)) return false;
      for (const item of active) {
        runs.resolveWait({ waitId: item.id, actor: { kind: 'system' }, resolution: { computerAssistanceId: wait.id } });
      }
      runs.setStatus({ runId: run.id, expectedVersion: run.version, from: ['waiting'], to: 'running', actor: { kind: 'system' } });
    }
    waits.set(input.conversationId, { ...wait, status: 'resuming', resumeRunId: input.runId });
    return true;
  });
}

export function finishComputerAssistanceResume(input: SessionInput, completed: boolean): void {
  if (!isComputerAssistanceInputId(input.clientMessageId)) return;
  runSqliteWriteTransaction(() => {
    const wait = getComputerAssistance(input.conversationId);
    if (!wait || (wait.status !== 'queued' && wait.status !== 'resuming') || wait.resumeInputId !== input.id) return;
    waits.set(input.conversationId, { ...wait, status: completed ? 'completed' : 'failed' });
  });
}

export function failStaleComputerAssistanceQueue(conversationId: string, resumeInputId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  return runSqliteWriteTransaction(() => {
    const wait = getComputerAssistance(conversationId);
    if (wait?.status !== 'queued' || wait.resumeInputId !== resumeInputId) return false;
    const input = getSessionInputById(conversationId, resumeInputId);
    if (input?.status === 'queued') return false;
    cancelTaskWaiting(wait);
    waits.set(conversationId, { ...wait, status: 'failed' });
    return true;
  });
}

export function pauseComputerAssistance(conversationId: string, assistanceId: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  return runSqliteWriteTransaction(() => {
    const wait = getComputerAssistance(conversationId);
    if (!wait || wait.id !== assistanceId || wait.status !== 'waiting') return false;
    waits.set(conversationId, { ...wait, status: 'paused' });
    return true;
  });
}

export function cancelComputerAssistance(conversationId: string, assistanceId?: string): boolean {
  if (!isXopcDatabaseOpen()) return false;
  return runSqliteWriteTransaction(() => {
    const wait = getComputerAssistance(conversationId);
    if (!wait) return false;
    if (assistanceId !== undefined && (wait.id !== assistanceId || (wait.status !== 'waiting' && wait.status !== 'paused'))) return false;
    if (wait.status === 'waiting' || wait.status === 'paused' || wait.status === 'queued' || wait.status === 'resuming') {
      cancelTaskWaiting(wait);
      waits.set(conversationId, { ...wait, status: 'cancelled' });
      return true;
    }
    return false;
  });
}

export function reconcileComputerAssistance(): string[] {
  if (!isXopcDatabaseOpen()) return [];
  return runSqliteWriteTransaction(() => {
    const ready: string[] = [];
    for (const wait of waits.values()) {
      if (getComputerAssistance(wait.conversationId)?.id !== wait.id) {
        waits.delete(wait.conversationId);
      } else if (wait.status === 'waiting' || wait.status === 'paused') {
        cancelTaskWaiting(wait);
        waits.set(wait.conversationId, { ...wait, status: 'cancelled' });
        ready.push(wait.conversationId);
      } else if (wait.status === 'queued' || wait.status === 'resuming') {
        const input = getSessionInputById(wait.conversationId, wait.resumeInputId);
        if (wait.status === 'queued' && input?.status === 'queued') ready.push(wait.conversationId);
        else {
          cancelTaskWaiting(wait);
          waits.set(wait.conversationId, { ...wait, status: 'failed' });
        }
      }
    }
    return ready;
  });
}
