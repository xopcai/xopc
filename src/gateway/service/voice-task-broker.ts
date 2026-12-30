import type { RealtimeDelivery, RealtimeEvent, RealtimeSubscriptionHandle } from '../../realtime/broker.js';
import {
  findLatestSessionInputByTaskRunId,
  type SessionInput,
} from '../../storage/sqlite/session-input-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { TaskApplicationService } from '../../tasks/task-application-service.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import type { VoiceAgentBroker, VoiceAgentEvent, VoiceAgentTask } from '../../voice/realtime/agentBroker.js';
import { summarizeVoiceTaskTitle } from '../../voice/realtime/chat-publication.js';

const RUN_ASSIGNMENT_TIMEOUT_MS = 10_000;
const CONTINUATION_ASSIGNMENT_TIMEOUT_MS = 15_000;
const POLL_INTERVAL_MS = 25;
const MAX_TRACKED_TASKS = 256;

const ACTIVE_TASK_RUN_STATUSES = new Set(['queued', 'running', 'waiting']);
const TERMINAL_TASK_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled', 'timed_out', 'interrupted']);

export interface VoiceTaskBrokerDeps {
  dispatchTaskRuns: () => void;
  subscribe: (topic: string, afterSeq: number, listener: (event: RealtimeEvent) => void) => RealtimeSubscriptionHandle;
  cancelAgentRun: (agentRunId: string) => Promise<boolean | void>;
  /** Optional overrides for deterministic unit tests. */
  taskApp?: TaskApplicationService;
  tasks?: TaskRepository;
  runs?: TaskRunRepository;
  findLatestInputByTaskRunId?: (taskRunId: string) => SessionInput | undefined;
  listActiveVoiceTasks?: (conversationId: string) => Array<{
    taskId: string;
    taskRunId: string;
    title: string;
  }>;
  pollIntervalMs?: number;
  assignmentTimeoutMs?: number;
}

interface TrackedVoiceTask {
  taskId: string;
  taskRunId: string;
  agentRunId?: string;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const finish = () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Voice task subscription cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
}

function eventData(delivery: RealtimeDelivery): VoiceAgentEvent | undefined {
  if (delivery.kind !== 'realtime.event') return undefined;
  const value = delivery.payload.data;
  return value && typeof value === 'object' && typeof (value as { type?: unknown }).type === 'string'
    ? (value as VoiceAgentEvent)
    : undefined;
}

function defaultListActiveVoiceTasks(conversationId: string): Array<{
  taskId: string;
  taskRunId: string;
  title: string;
}> {
  const rows = getSqliteDatabase().prepare(`
    SELECT t.task_id, t.title, r.run_id
    FROM task_origin_links o
    JOIN tasks t ON t.task_id = o.task_id
    JOIN task_runs r ON r.task_id = t.task_id
    WHERE o.conversation_id = ?
      AND t.status NOT IN ('completed', 'failed', 'cancelled')
      AND t.creation_idempotency_key LIKE 'voice%'
      AND r.parent_run_id IS NULL
      AND r.status IN ('queued', 'running', 'waiting')
    ORDER BY r.queued_at DESC
    LIMIT 32
  `).all(conversationId) as Array<{ task_id: string; title: string; run_id: string }>;
  return rows.map((row) => ({
    taskId: row.task_id,
    taskRunId: row.run_id,
    title: row.title,
  }));
}

/**
 * Unifies Voice `agent_execute` onto durable isolated background Tasks.
 *
 * Each voice delegation creates a real Task linked to the main conversation,
 * executes inside its own isolated worker session via TaskRunDispatcher (so
 * voice transcript appends never collide with worker compaction, and tasks get
 * default budget wind-down + closing continuation recovery), and streams live
 * worker events back to the active voice call.
 */
export class VoiceTaskBroker implements VoiceAgentBroker {
  private readonly tracked = new Map<string, TrackedVoiceTask>();
  private readonly taskApp: TaskApplicationService;
  private readonly tasks: TaskRepository;
  private readonly runs: TaskRunRepository;
  private readonly findInput: (taskRunId: string) => SessionInput | undefined;
  private readonly listActive: (conversationId: string) => Array<{ taskId: string; taskRunId: string; title: string }>;
  private readonly pollMs: number;
  private readonly assignmentTimeoutMs: number;

  constructor(private readonly deps: VoiceTaskBrokerDeps) {
    this.taskApp = deps.taskApp ?? new TaskApplicationService();
    this.tasks = deps.tasks ?? new TaskRepository();
    this.runs = deps.runs ?? new TaskRunRepository();
    this.findInput = deps.findLatestInputByTaskRunId ?? findLatestSessionInputByTaskRunId;
    this.listActive = deps.listActiveVoiceTasks ?? defaultListActiveVoiceTasks;
    this.pollMs = deps.pollIntervalMs ?? POLL_INTERVAL_MS;
    this.assignmentTimeoutMs = deps.assignmentTimeoutMs ?? RUN_ASSIGNMENT_TIMEOUT_MS;
  }

  private track(entry: TrackedVoiceTask): void {
    this.tracked.set(entry.taskId, entry);
    if (this.tracked.size > MAX_TRACKED_TASKS) {
      const oldest = this.tracked.keys().next().value;
      if (oldest) this.tracked.delete(oldest);
    }
  }

  restore(input: { conversationId: string; expectedTranscriptId: string; signal: AbortSignal }): VoiceAgentTask[] {
    if (input.signal.aborted) return [];
    const results: VoiceAgentTask[] = [];
    for (const active of this.listActive(input.conversationId)) {
      const latestInput = this.findInput(active.taskRunId);
      const agentRunId = latestInput?.runId ?? latestInput?.targetRunId;
      this.track({ taskId: active.taskId, taskRunId: active.taskRunId, agentRunId });
      const title = summarizeVoiceTaskTitle(active.title) ?? active.title;
      results.push({
        taskId: active.taskId,
        runId: active.taskRunId,
        ...(title ? { title } : {}),
        events: this.streamTaskRun(active.taskId, active.taskRunId, agentRunId, input.signal),
      });
    }
    return results;
  }

  async delegate(input: {
    conversationId: string;
    expectedTranscriptId: string;
    turnId: string;
    text: string;
    signal: AbortSignal;
    clientMessageId?: string;
  }): Promise<VoiceAgentTask> {
    const idempotencyKey = input.clientMessageId
      ? (input.clientMessageId.startsWith('voice:') ? input.clientMessageId : `voice:${input.clientMessageId}`)
      : `voice:${input.expectedTranscriptId}:${input.turnId}`;
    const goal = input.text.trim();
    const title = summarizeVoiceTaskTitle(goal) ?? goal.slice(0, 80);

    const created = this.taskApp.create(
      {
        idempotencyKey,
        title,
        body: goal,
        priority: 'normal',
        originConversationId: input.conversationId,
        contract: {
          objective: goal,
          expectedOutputs: [],
          constraints: [],
          outputDestinations: [],
        },
        activation: {
          mode: 'start',
        },
        context: [],
      },
      { kind: 'user', id: 'voice' },
      { linkRunningOriginInput: false },
    );

    if (!created.ok) {
      throw new Error(`Voice task creation failed: ${created.reason}`);
    }

    const taskId = created.model.task.id;
    const taskRunId = created.runId ?? this.runs.getLatestRoot(taskId)?.id;
    if (!taskRunId) {
      throw new Error('Voice task was created without an active task run');
    }

    this.deps.dispatchTaskRuns();

    const assigned = await this.waitForAgentRun(taskRunId, undefined, this.assignmentTimeoutMs, input.signal);
    this.track({ taskId, taskRunId, agentRunId: assigned.agentRunId });

    return {
      taskId,
      runId: taskRunId,
      ...(title ? { title } : {}),
      events: this.streamTaskRun(taskId, taskRunId, assigned.agentRunId, input.signal, assigned.terminalStatus),
    };
  }

  async cancel(taskId: string): Promise<boolean> {
    const tracked = this.tracked.get(taskId);
    const task = this.tasks.get(taskId);
    if (!task || task.status === 'completed' || task.status === 'cancelled') {
      this.tracked.delete(taskId);
      return false;
    }

    const latestRun = this.runs.getLatestRoot(taskId);
    const latestInput = latestRun ? this.findInput(latestRun.id) : undefined;
    const agentRunId = latestInput?.runId ?? latestInput?.targetRunId ?? tracked?.agentRunId;

    const closed = this.taskApp.execute({
      taskId,
      expectedVersion: task.version,
      idempotencyKey: `voice-cancel:${taskId}:${task.version}`,
      command: {
        type: 'cancel',
      },
      actor: { kind: 'user', id: 'voice' },
    });

    let aborted = false;
    if (agentRunId) {
      const abortResult = await this.deps.cancelAgentRun(agentRunId);
      aborted = abortResult !== false;
    }

    this.tracked.delete(taskId);
    return closed.ok || aborted;
  }

  private async waitForAgentRun(
    taskRunId: string,
    previousAgentRunId: string | undefined,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<{ agentRunId?: string; terminalStatus?: string }> {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const input = this.findInput(taskRunId);
      const candidateRunId = input?.runId ?? input?.targetRunId;
      if (candidateRunId && candidateRunId !== previousAgentRunId) {
        return { agentRunId: candidateRunId };
      }

      const run = this.runs.get(taskRunId);
      if (run && TERMINAL_TASK_RUN_STATUSES.has(run.status)) {
        return { agentRunId: candidateRunId, terminalStatus: run.status };
      }

      if (Date.now() >= deadline) {
        return { agentRunId: candidateRunId };
      }
      await sleep(this.pollMs, signal);
    }
  }

  private async *streamTaskRun(
    taskId: string,
    taskRunId: string,
    initialAgentRunId: string | undefined,
    signal: AbortSignal,
    initialTerminalStatus?: string,
  ): AsyncGenerator<VoiceAgentEvent> {
    let currentAgentRunId = initialAgentRunId;

    if (!currentAgentRunId) {
      if (initialTerminalStatus) {
        this.tracked.delete(taskId);
        yield {
          type: 'run_end',
          payload: {
            status: initialTerminalStatus === 'succeeded'
              ? 'completed'
              : initialTerminalStatus === 'cancelled'
                ? 'cancelled'
                : 'failed',
          },
        };
        return;
      }
      const assigned = await this.waitForAgentRun(taskRunId, undefined, this.assignmentTimeoutMs, signal);
      currentAgentRunId = assigned.agentRunId;
      if (!currentAgentRunId) {
        this.tracked.delete(taskId);
        if (assigned.terminalStatus) {
          yield {
            type: 'run_end',
            payload: {
              status: assigned.terminalStatus === 'succeeded'
                ? 'completed'
                : assigned.terminalStatus === 'cancelled'
                  ? 'cancelled'
                  : 'failed',
            },
          };
          return;
        }
        throw new Error('Voice background task run assignment timed out');
      }
      this.track({ taskId, taskRunId, agentRunId: currentAgentRunId });
    }

    while (!signal.aborted && currentAgentRunId) {
      const result = yield* this.consumeSingleAgentRun(currentAgentRunId, signal);
      if (signal.aborted) return;

      // Check whether the durable task run scheduled a Closing continuation turn
      // (e.g., after a model timeout/abort). If so, seamlessly follow the next worker turn.
      const run = this.runs.get(taskRunId);
      const waits = this.runs.listActiveWaits(taskId);
      const waitingForUser = waits.some((w) => w.kind === 'approval' || w.kind === 'user_input');

      if (run && ACTIVE_TASK_RUN_STATUSES.has(run.status) && !waitingForUser) {
        this.deps.dispatchTaskRuns();
        const next = await this.waitForAgentRun(
          taskRunId,
          currentAgentRunId,
          CONTINUATION_ASSIGNMENT_TIMEOUT_MS,
          signal,
        );
        if (next.agentRunId && next.agentRunId !== currentAgentRunId) {
          currentAgentRunId = next.agentRunId;
          this.track({ taskId, taskRunId, agentRunId: currentAgentRunId });
          continue;
        }
      }

      this.tracked.delete(taskId);
      if (waitingForUser) {
        yield {
          type: 'run_end',
          payload: { status: 'suspended' },
        };
      } else if (result.terminalEvent) {
        yield result.terminalEvent;
      } else {
        yield {
          type: 'run_end',
          payload: {
            status: run?.status === 'succeeded'
              ? 'completed'
              : run?.status === 'cancelled'
                ? 'cancelled'
                : 'failed',
          },
        };
      }
      return;
    }
  }

  private async *consumeSingleAgentRun(
    agentRunId: string,
    signal: AbortSignal,
  ): AsyncGenerator<VoiceAgentEvent, { terminalEvent?: VoiceAgentEvent }> {
    const topic = `run:${agentRunId}`;
    const queued: RealtimeDelivery[] = [];
    let wake: (() => void) | undefined;
    const push = (event: RealtimeDelivery) => {
      queued.push(event);
      wake?.();
      wake = undefined;
    };
    const subscription = this.deps.subscribe(topic, 0, push);
    subscription.initial.forEach(push);
    const onAbort = () => {
      wake?.();
      wake = undefined;
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      while (!signal.aborted) {
        if (!queued.length) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
        if (signal.aborted) return {};
        const delivery = queued.shift();
        if (!delivery) continue;
        if (delivery.kind === 'realtime.gap') {
          throw new Error('Voice task event history is unavailable');
        }
        const event = eventData(delivery);
        if (!event) continue;
        if (event.type === 'run_end' || event.type === 'stream_end') {
          return { terminalEvent: event };
        }
        yield event;
      }
      return {};
    } finally {
      signal.removeEventListener('abort', onAbort);
      subscription.unsubscribe();
    }
  }
}
