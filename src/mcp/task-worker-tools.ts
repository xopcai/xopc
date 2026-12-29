import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { parseResultReferenceId, type GatewayScope } from '@xopcai/gateway-contract';

import {
  CapabilityError,
  defineAtomicCapability,
  defineReadCapability,
  type CapabilityContext,
  type CapabilityDispatcher,
} from '../capabilities/runtime/dispatcher.js';
import type { Config } from '../config/schema.js';
import { effectiveWorkspacePathForSession } from '../session/session-workspace.js';
import { TaskCollaborationRepository } from '../tasks/task-collaboration-repository.js';
import { TaskConversationRepository } from '../tasks/task-conversation-repository.js';
import {
  assertTaskHandoffExecutorAccess,
  materializeTaskHandoffFile,
  readTaskConversationExcerpts,
  readTaskHandoffSource,
  resolveTaskHandoffReferences,
} from '../tasks/task-handoff.js';
import { recordTaskLiveToolStart } from '../tasks/task-live-activity.js';
import { TaskRepository } from '../tasks/task-repository.js';
import { TaskRunRepository } from '../tasks/task-run-repository.js';

export const TASK_WORKER_CAPABILITY_IDS = [
  'xopc.task_worker.handoff_read',
  'xopc.task_worker.report_progress',
  'xopc.task_worker.ask_owner',
  'xopc.task_worker.ack_instruction',
] as const;

const HandoffReadInputSchema = z.strictObject({
  section: z.enum(['brief', 'handoff', 'source', 'messages']).default('handoff'),
  offset: z.number().int().min(0).optional(),
  sourceIndex: z.number().int().min(0).optional(),
  materialize: z.boolean().optional(),
  query: z.string().trim().min(1).max(300).optional(),
  revision: z.string().trim().min(1).max(200).optional(),
  cursor: z.string().trim().min(1).max(500).optional(),
  sectionId: z.string().trim().min(1).max(200).optional(),
  afterSequence: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

const ReportProgressInputSchema = z.strictObject({
  summary: z.string().trim().min(1).max(2000),
  stage: z.string().trim().min(1).max(120).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const AskOwnerInputSchema = z.strictObject({
  question: z.string().trim().min(1).max(4000),
  choices: z.array(z.strictObject({
    id: z.string().trim().min(1).max(120),
    label: z.string().trim().min(1).max(200),
    description: z.string().trim().max(400).optional(),
  })).max(10).optional(),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const AckInstructionInputSchema = z.strictObject({
  causationId: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(2000),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
});

const GenericTaskWorkerOutputSchema = z.record(z.string(), z.unknown());

type TaskWorkerProductTool = {
  scope: GatewayScope;
  input: z.ZodType;
  output: z.ZodType;
  description: string;
};

export const mcpTaskWorkerTools: Record<(typeof TASK_WORKER_CAPABILITY_IDS)[number], TaskWorkerProductTool> = {
  'xopc.task_worker.handoff_read': {
    scope: 'workspace.read',
    input: HandoffReadInputSchema,
    output: GenericTaskWorkerOutputSchema,
    description: 'Read the active delegated Task brief, original user request, pinned handoff sources, or collaboration messages.',
  },
  'xopc.task_worker.report_progress': {
    scope: 'workspace.write',
    input: ReportProgressInputSchema,
    output: GenericTaskWorkerOutputSchema,
    description: 'Report a concise milestone progress update for the active delegated Task to its owner.',
  },
  'xopc.task_worker.ask_owner': {
    scope: 'workspace.write',
    input: AskOwnerInputSchema,
    output: GenericTaskWorkerOutputSchema,
    description: 'Ask the task owner (Ada / user) a blocking question with optional choices, then end this turn so the task waits for their answer.',
  },
  'xopc.task_worker.ack_instruction': {
    scope: 'workspace.write',
    input: AckInstructionInputSchema,
    output: GenericTaskWorkerOutputSchema,
    description: 'Acknowledge receipt of a follow-up instruction from the task owner (provide causationId).',
  },
};

function requireActiveTaskSession(ctx: CapabilityContext) {
  const conversationId = ctx.conversationId?.trim();
  if (!conversationId) {
    throw new CapabilityError('FORBIDDEN', 'Task worker tools require an active delegated task session.');
  }
  const active = new TaskConversationRepository().resolveActiveExecutionSession(conversationId);
  if (!active) {
    throw new CapabilityError('FORBIDDEN', 'No active delegated Task run is bound to this session.');
  }
  return { conversationId, active };
}

function pageText(text: string, offset = 0) {
  return {
    text: text.slice(offset, offset + 4_000),
    offset,
    totalChars: text.length,
    ...(offset + 4_000 < text.length ? { nextOffset: offset + 4_000 } : {}),
  };
}

export function registerTaskWorkerTools(
  dispatcher: CapabilityDispatcher,
  deps: { getConfig: () => Config },
): void {
  dispatcher.register(defineReadCapability({
    id: 'xopc.task_worker.handoff_read',
    majorVersion: 1,
    effect: 'read',
    surfaces: ['mcp'],
    scopes: ['workspace.read'],
    description: mcpTaskWorkerTools['xopc.task_worker.handoff_read'].description,
    input: HandoffReadInputSchema,
    output: GenericTaskWorkerOutputSchema,
    execute: async (input, ctx) => {
      const { conversationId, active } = requireActiveTaskSession(ctx);
      const cfg = deps.getConfig();
      if (input.section === 'brief') {
        const task = new TaskRepository().require(active.taskId);
        return {
          ok: true,
          taskId: task.id,
          title: task.title,
          objective: task.contract?.objective ?? task.title,
          brief: pageText(task.body ?? '', input.offset ?? 0),
        };
      }
      if (input.section === 'messages') {
        const board = new TaskCollaborationRepository();
        const limit = input.limit ?? 10;
        const rows = board.list(active.taskId, input.afterSequence ?? 0, limit + 1);
        const entries = rows.slice(0, limit);
        return {
          ok: true,
          taskId: active.taskId,
          entries,
          ...(rows.length > limit ? { nextAfterSequence: entries.at(-1)?.sequence } : {}),
        };
      }
      if (input.section === 'handoff') {
        const handoff = await resolveTaskHandoffReferences(active.taskId, cfg);
        if (active.agentId) assertTaskHandoffExecutorAccess(active.taskId, active.agentId);
        if (!handoff) return { ok: true, available: false };
        const conversationExcerpts = readTaskConversationExcerpts(handoff, cfg);
        return {
          ok: true,
          ...handoff,
          originalRequest: pageText(handoff.originalRequest ?? '', input.offset ?? 0),
          interpretation: undefined,
          ...(conversationExcerpts ? { conversationExcerpts } : {}),
          sources: handoff.sources.map(({ text: _text, ...source }, sourceIndex) => ({
            ...source,
            sourceIndex,
            materializable: (source.kind === 'file' && source.representation !== 'directory')
              || (source.kind === 'result' && parseResultReferenceId(source.sourceId)?.sourceId !== 'body'),
          })),
        };
      }
      if (active.agentId) assertTaskHandoffExecutorAccess(active.taskId, active.agentId);
      const sourceIndex = input.sourceIndex ?? 0;
      if (input.materialize) {
        const workspace = effectiveWorkspacePathForSession(cfg, conversationId, undefined);
        const materialized = await materializeTaskHandoffFile(active.taskId, sourceIndex, workspace, cfg);
        return { ok: true, materialized };
      }
      const source = await readTaskHandoffSource(
        active.taskId,
        sourceIndex,
        {
          command: input.query ? 'search' : 'read',
          offset: input.offset,
          limit: 4_000,
          query: input.query,
          revision: input.revision,
          cursor: input.cursor,
          sectionId: input.sectionId,
        },
        cfg,
      );
      return { ok: true, source };
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.task_worker.report_progress',
    majorVersion: 1,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['workspace.write'],
    description: mcpTaskWorkerTools['xopc.task_worker.report_progress'].description,
    input: ReportProgressInputSchema,
    output: GenericTaskWorkerOutputSchema,
    execute: (input, ctx) => {
      const { active } = requireActiveTaskSession(ctx);
      const runs = new TaskRunRepository();
      const activeRun = runs.getActiveRoot(active.taskId);
      const board = new TaskCollaborationRepository();
      const entry = board.append({
        taskId: active.taskId,
        taskRunId: activeRun?.id ?? active.runId,
        authorKind: 'worker_agent',
        authorId: active.agentId ?? 'external-worker',
        kind: 'progress',
        body: input.summary,
        idempotencyKey: input.idempotencyKey ?? `ext-progress:${active.taskId}:${randomUUID()}`,
      });
      if (activeRun) {
        recordTaskLiveToolStart(active.taskId, activeRun.id, 'task_collaboration', {
          category: 'other',
          action: 'report_progress',
          target: input.summary.slice(0, 120),
        } as never, /[\u4e00-\u9fff]/.test(input.summary));
      }
      return {
        ok: true,
        taskId: active.taskId,
        entryId: entry.id,
        sequence: entry.sequence,
      };
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.task_worker.ask_owner',
    majorVersion: 1,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['workspace.write'],
    description: mcpTaskWorkerTools['xopc.task_worker.ask_owner'].description,
    input: AskOwnerInputSchema,
    output: GenericTaskWorkerOutputSchema,
    execute: (input, ctx) => {
      const { active } = requireActiveTaskSession(ctx);
      const runs = new TaskRunRepository();
      const activeRun = runs.getActiveRoot(active.taskId);
      const board = new TaskCollaborationRepository();
      const body = input.choices?.length
        ? `${input.question}\n\nOptions:\n${input.choices.map((c) => `- ${c.label}${c.description ? `: ${c.description}` : ''}`).join('\n')}`
        : input.question;
      const entry = board.append({
        taskId: active.taskId,
        taskRunId: activeRun?.id ?? active.runId,
        authorKind: 'worker_agent',
        authorId: active.agentId ?? 'external-worker',
        kind: 'question',
        body,
        idempotencyKey: input.idempotencyKey ?? `ext-question:${active.taskId}:${randomUUID()}`,
      });
      const wait = runs.createWait({
        taskId: active.taskId,
        taskRunId: activeRun?.id ?? active.runId,
        kind: 'external_event',
        reason: input.question,
        condition: {
          collaborationEntryId: entry.id,
          ...(input.choices?.length ? { choices: input.choices } : {}),
        },
      });
      if (activeRun && activeRun.status === 'running') {
        runs.setStatus({
          runId: activeRun.id,
          expectedVersion: activeRun.version,
          from: ['running'],
          to: 'waiting',
          actor: { kind: 'agent', id: active.agentId ?? 'external-worker' },
        });
      }
      return {
        ok: true,
        taskId: active.taskId,
        entryId: entry.id,
        waitId: wait.id,
        guidance: 'Question recorded and task placed in waiting state. End this turn now and wait for the owner response.',
      };
    },
  }));

  dispatcher.register(defineAtomicCapability({
    id: 'xopc.task_worker.ack_instruction',
    majorVersion: 1,
    effect: 'local-write',
    surfaces: ['mcp'],
    scopes: ['workspace.write'],
    description: mcpTaskWorkerTools['xopc.task_worker.ack_instruction'].description,
    input: AckInstructionInputSchema,
    output: GenericTaskWorkerOutputSchema,
    execute: (input, ctx) => {
      const { active } = requireActiveTaskSession(ctx);
      const runs = new TaskRunRepository();
      const activeRun = runs.getActiveRoot(active.taskId);
      const board = new TaskCollaborationRepository();
      const entry = board.append({
        taskId: active.taskId,
        taskRunId: activeRun?.id ?? active.runId,
        authorKind: 'worker_agent',
        authorId: active.agentId ?? 'external-worker',
        kind: 'ack',
        body: input.summary,
        causationId: input.causationId,
        idempotencyKey: input.idempotencyKey ?? `ack:${active.agentId ?? 'external'}:${input.causationId}`,
      });
      return {
        ok: true,
        taskId: active.taskId,
        entryId: entry.id,
        sequence: entry.sequence,
      };
    },
  }));
}
