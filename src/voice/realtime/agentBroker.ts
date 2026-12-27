import type { RealtimeDelivery, RealtimeEvent, RealtimeSubscriptionHandle } from '../../realtime/broker.js';
import type { SessionInput, SessionInputState } from '../../storage/sqlite/session-input-repository.js';
import type { SubmitSessionInput } from '../../gateway/service/session-input-coordinator.js';

const RUN_ASSIGNMENT_TIMEOUT_MS = 5_000;
const RUN_ASSIGNMENT_POLL_MS = 20;
const MAX_TRACKED_TASKS = 256;

export interface VoiceAgentEvent { type: string; payload?: Record<string, unknown> }
export interface VoiceAgentTask { taskId: string; runId: string; events: AsyncIterable<VoiceAgentEvent> }
export interface VoiceAgentBroker {
  restore?: (input: { conversationId: string; expectedTranscriptId: string; signal: AbortSignal }) => VoiceAgentTask[];
  delegate(input: { conversationId: string; expectedTranscriptId: string; turnId: string; text: string; signal: AbortSignal;
    clientMessageId?: string; origin?: SubmitSessionInput['origin'] }): Promise<VoiceAgentTask>;
  cancel(taskId: string): Promise<boolean>;
}

type SubmitResult =
  | { ok: true; effectiveDelivery: 'next' | 'steer'; state: SessionInputState }
  | { ok: false; code: string };
type BrokerDependencies = {
  submit(input: SubmitSessionInput): Promise<SubmitResult>;
  find(conversationId: string, clientMessageId: string): SessionInput | undefined;
  snapshot(conversationId: string): SessionInputState;
  /** Optional zero-polling wake subscription notified whenever session_inputs changes for a conversation. */
  onInputStateChange?: (conversationId: string, listener: () => void) => () => void;
  runTopic?: (conversationId: string, runId: string) => string;
  currentSequence(topic: string): number;
  subscribe(topic: string, afterSeq: number, listener: (event: RealtimeEvent) => void): RealtimeSubscriptionHandle;
  cancelRun(runId: string): Promise<boolean | void>;
};

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => { signal.removeEventListener('abort', abort); resolve(); };
    const timer = setTimeout(finish, ms);
    const abort = () => { clearTimeout(timer); reject(signal.reason ?? new Error('Voice task subscription cancelled')); };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

function eventData(delivery: RealtimeDelivery): VoiceAgentEvent | undefined {
  if (delivery.kind !== 'realtime.event') return undefined;
  const value = delivery.payload.data;
  return value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string'
    ? value as VoiceAgentEvent : undefined;
}

/** Durable voice-to-Agent boundary. Playback and socket cancellation only detach event delivery. */
export class DurableVoiceAgentBroker implements VoiceAgentBroker {
  private readonly runByTask = new Map<string, string>();
  constructor(private readonly deps: BrokerDependencies) {}

  restore(input: { conversationId: string; expectedTranscriptId: string; signal: AbortSignal }): VoiceAgentTask[] {
    if (input.signal.aborted) return [];
    const tasks = new Map<string, VoiceAgentTask>();
    for (const row of this.deps.snapshot(input.conversationId).inputs) {
      const runId = row.runId ?? row.targetRunId;
      if (!runId || row.conversationId !== input.conversationId || tasks.has(runId) || tasks.size >= 32 || row.origin.type !== 'channel' || row.origin.channel !== 'voice'
        || (row.expectedTranscriptId && row.expectedTranscriptId !== input.expectedTranscriptId)
        || !['running', 'injecting'].includes(row.status)) continue;
      this.runByTask.set(row.id, runId);
      if (this.runByTask.size > MAX_TRACKED_TASKS) this.runByTask.delete(this.runByTask.keys().next().value!);
      const topic = this.deps.runTopic?.(input.conversationId, runId) ?? `run:${runId}`;
      tasks.set(runId, { taskId: row.id, runId, events: this.events(row.id, runId, topic, 0, input.signal, false) });
    }
    return [...tasks.values()];
  }

  async delegate(input: { conversationId: string; expectedTranscriptId: string; turnId: string; text: string; signal: AbortSignal;
    clientMessageId?: string; origin?: SubmitSessionInput['origin'] }): Promise<VoiceAgentTask> {
    const clientMessageId = input.clientMessageId ?? `voice:${input.expectedTranscriptId}:${input.turnId}`;
    const state = this.deps.snapshot(input.conversationId);
    const activeRunId = state.activeRunId;
    if (input.origin?.type === 'system' && input.origin.source === 'task_update'
      && (activeRunId || state.inputs.some((item) => ['queued', 'running', 'injecting'].includes(item.status)))) {
      throw new Error('Task update cannot overtake an active or queued voice turn');
    }
    const activeRunCursor = activeRunId ? this.deps.currentSequence(this.deps.runTopic?.(input.conversationId, activeRunId) ?? `run:${activeRunId}`) : 0;
    const result = await this.deps.submit({ conversationId: input.conversationId, expectedTranscriptId: input.expectedTranscriptId,
      clientMessageId, delivery: activeRunId ? 'steer' : 'next', content: input.text,
      origin: input.origin ?? { type: 'channel', channel: 'voice' } });
    if (result.ok === false) throw new Error(`Voice task submission failed: ${result.code}`);

    const deadline = Date.now() + RUN_ASSIGNMENT_TIMEOUT_MS;
    let row = this.deps.find(input.conversationId, clientMessageId);
    if (!row?.runId && !row?.targetRunId) {
      if (this.deps.onInputStateChange) {
        row = await new Promise<SessionInput | undefined>((resolve, reject) => {
          let settled = false;
          const finish = (value?: SessionInput, err?: unknown) => {
            if (settled) return;
            settled = true;
            clearTimeout(timeout);
            input.signal.removeEventListener('abort', onAbort);
            unsubscribe();
            if (err !== undefined) reject(err);
            else resolve(value);
          };
          const check = () => {
            const latest = this.deps.find(input.conversationId, clientMessageId);
            if (latest?.runId || latest?.targetRunId) {
              finish(latest);
              return;
            }
            if (latest && ['completed', 'cancelled', 'failed', 'interrupted'].includes(latest.status)) {
              finish(undefined, new Error(latest.error ?? `Voice task ended before assignment: ${latest.status}`));
            }
          };
          const onAbort = () => finish(undefined, input.signal.reason ?? new Error('Voice task subscription cancelled'));
          const timeout = setTimeout(
            () => finish(undefined, new Error('Voice task run assignment timed out')),
            Math.max(1, deadline - Date.now()),
          );
          const unsubscribe = this.deps.onInputStateChange!(input.conversationId, check);
          input.signal.addEventListener('abort', onAbort, { once: true });
          if (input.signal.aborted) { onAbort(); return; }
          check();
        });
      } else {
        while (!row?.runId && !row?.targetRunId) {
          if (row && ['completed', 'cancelled', 'failed', 'interrupted'].includes(row.status)) {
            throw new Error(row.error ?? `Voice task ended before assignment: ${row.status}`);
          }
          if (Date.now() >= deadline) throw new Error('Voice task run assignment timed out');
          await sleep(RUN_ASSIGNMENT_POLL_MS, input.signal);
          row = this.deps.find(input.conversationId, clientMessageId);
        }
      }
    }
    if (!row?.runId && !row?.targetRunId) throw new Error('Voice task run assignment timed out');
    const runId = row.runId ?? row.targetRunId!;
    this.runByTask.set(row.id, runId);
    if (this.runByTask.size > MAX_TRACKED_TASKS) this.runByTask.delete(this.runByTask.keys().next().value!);
    const afterSeq = result.effectiveDelivery === 'steer' && runId === activeRunId ? activeRunCursor : 0;
    return { taskId: row.id, runId, events: this.events(row.id, runId, this.deps.runTopic?.(input.conversationId, runId) ?? `run:${runId}`, afterSeq, input.signal, ['completed', 'cancelled', 'failed', 'interrupted'].includes(row.status)) };
  }

  async cancel(taskId: string): Promise<boolean> {
    const runId = this.runByTask.get(taskId);
    if (!runId) return false;
    if (await this.deps.cancelRun(runId) === false) return false;
    this.runByTask.delete(taskId);
    return true;
  }

  private async *events(taskId: string, runId: string, topic: string, afterSeq: number, signal: AbortSignal, ended: boolean): AsyncGenerator<VoiceAgentEvent> {
    const queued: RealtimeDelivery[] = [];
    let wake: (() => void) | undefined;
    const push = (event: RealtimeDelivery) => { queued.push(event); wake?.(); wake = undefined; };
    const subscription = this.deps.subscribe(topic, afterSeq, push);
    subscription.initial.forEach(push);
    const abort = () => { wake?.(); wake = undefined; };
    signal.addEventListener('abort', abort, { once: true });
    try {
      if (ended && !subscription.initial.some((delivery) => {
        const event = eventData(delivery);
        return event?.type === 'run_end';
      })) throw new Error('Completed voice task event history is unavailable');
      while (!signal.aborted) {
        if (!queued.length) await new Promise<void>(resolve => { wake = resolve; });
        if (signal.aborted) return;
        const delivery = queued.shift();
        if (!delivery) continue;
        if (delivery.kind === 'realtime.gap') throw new Error('Voice task event history is unavailable');
        const event = eventData(delivery);
        if (!event) continue;
        yield event;
        if (event.type === 'run_end') {
          this.runByTask.delete(taskId);
          return;
        }
      }
    } finally {
      signal.removeEventListener('abort', abort);
      subscription.unsubscribe();
    }
  }
}
