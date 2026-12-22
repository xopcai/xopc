import type { AgentTool } from '@earendil-works/pi-agent-core';
import { Type, type Static } from '@sinclair/typebox';

import { parseResultReferenceId } from '@xopcai/gateway-contract';

import { resolveTaskHandoffReferences, readTaskConversationExcerpts, readTaskHandoffSource, materializeTaskHandoffFile, assertTaskHandoffExecutorAccess } from '../../tasks/task-handoff.js';
import { getEmbeddedExecutionSession } from '../embedded/execution-context.js';
import { TaskCollaborationRepository } from '../../tasks/task-collaboration-repository.js';
import { TaskRepository } from '../../tasks/task-repository.js';
import { TaskRunRepository } from '../../tasks/task-run-repository.js';
import { TaskReadModelProjector } from '../../tasks/task-read-model-projector.js';
import { TaskConversationRepository } from '../../tasks/task-conversation-repository.js';
import { createXopcUseTool, type XopcUseToolDeps } from './xopc-use-tool.js';

const Schema = Type.Object({
  command: Type.Unsafe<'get' | 'post'>(Type.String({ enum: ['get', 'post'] })),
  section: Type.Optional(Type.Unsafe<'collaboration' | 'task' | 'brief' | 'handoff' | 'source'>(
    Type.String({ enum: ['collaboration', 'task', 'brief', 'handoff', 'source'] }),
  )),
  offset: Type.Optional(Type.Integer({ minimum: 0 })),
  materialize: Type.Optional(Type.Boolean()),
  sourceIndex: Type.Optional(Type.Integer({ minimum: 0 })),
  toolCallId: Type.Optional(Type.String({ minLength: 1 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 300 })),
  revision: Type.Optional(Type.String()),
  cursor: Type.Optional(Type.String()),
  sectionId: Type.Optional(Type.String()),
  kind: Type.Optional(Type.Unsafe<'progress' | 'question' | 'ack'>(
    Type.String({ enum: ['progress', 'question', 'ack'] }),
  )),
  body: Type.Optional(Type.String({ minLength: 1, maxLength: 8000 })),
  causationId: Type.Optional(Type.String({ minLength: 1 })),
  entryId: Type.Optional(Type.String({ minLength: 1 })),
  afterSequence: Type.Optional(Type.Integer({ minimum: 0 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
  idempotencyKey: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
}, { additionalProperties: false });

/** Collaboration only: no product mutations, connection selection or external operations. */
export function createTaskCollaborationTool(deps: XopcUseToolDeps): AgentTool<typeof Schema> {
  return { name: 'task_collaboration', label: 'Task collaboration', parameters: Schema,
    description: 'Coordinate this Task with its originating chat. `get`: `brief` (4k pages), `handoff` (read current request/sources first), `source` (`sourceIndex`, optional `query`/`revision` or `materialize=true` into `executionInputRoot`), `task`, or messages (`afterSequence`/`limit`/`entryId`). `post`: `progress`, `question` (then end turn), or `ack` (with `causationId` for user/main_agent answer/instruction). Keep `idempotencyKey` on retries.',
    mutatesWorkspace: true, mutationScope: 'external', requiresExclusiveWorkspaceLock: false,
    async execute(toolCallId, input: Static<typeof Schema>, signal) {
      const conversationId = getEmbeddedExecutionSession() ?? deps.getCurrentConversationId?.();
      const active = conversationId ? new TaskConversationRepository().resolveActiveExecutionSession(conversationId) : undefined;
      if (!active || (deps.getCurrentAgentId?.() && active.agentId !== deps.getCurrentAgentId())) throw new Error('No active Task execution');
      if (input.command === 'get') {
        const page = (text: string) => {
          const offset = input.offset ?? 0;
          return { text: text.slice(offset, offset + 4000), offset, totalChars: text.length,
            ...(offset + 4000 < text.length ? { nextOffset: offset + 4000 } : {}) };
        };
        const reply = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }], details: {} });
        if (input.section === 'brief') return reply(page(new TaskRepository().require(active.taskId).body ?? ''));
        if (input.section === 'handoff') {
          const handoff = await resolveTaskHandoffReferences(active.taskId, deps.getConfig?.());
          assertTaskHandoffExecutorAccess(active.taskId, active.agentId!);
          if (!handoff) return reply({ available: false });
          const conversationExcerpts = readTaskConversationExcerpts(handoff, deps.getConfig?.());
          return reply({ ...handoff, originalRequest: page(handoff.originalRequest ?? ''), interpretation: undefined,
            ...(handoff.conversationExcerpts ? { conversationExcerpts } : {}),
            sources: handoff.sources.map(({ text: _text, ...source }, sourceIndex) => ({ ...source, sourceIndex,
              materializable: source.kind === 'file' && source.representation !== 'directory' || source.kind === 'result' && parseResultReferenceId(source.sourceId)?.sourceId !== 'body',
              sourceIndexScope: 'current_handoff_only' })) });
        }
        if (input.section === 'source') {
          assertTaskHandoffExecutorAccess(active.taskId, active.agentId!);
          if (input.materialize) {
            if (input.sourceIndex === undefined) throw new Error('Materialization requires sourceIndex from the CURRENT handoff manifest. Never reuse indices from earlier runs');
            const config = deps.getConfig?.(); const workspace = deps.getWorkspace?.();
            if (!config || !workspace) throw new Error('Execution workspace is unavailable');
            const source = await materializeTaskHandoffFile(active.taskId, input.sourceIndex ?? 0, workspace, config);
            return { ...reply(source), details: { taskSourceRead: { taskId: active.taskId, sourceIndex: input.sourceIndex ?? 0, materialized: true } } };
          }
          const source = await readTaskHandoffSource(active.taskId, input.sourceIndex ?? 0,
            { signal, command: input.query ? 'search' : 'read', offset: input.offset, limit: 4000, query: input.query, revision: input.revision, cursor: input.cursor, sectionId: input.sectionId }, deps.getConfig?.());
          const plain = 'text' in source && typeof source.text === 'string' ? [source.text]
            : 'items' in source && Array.isArray(source.items) ? source.items.map(item => item.text) : [];
          return { content: [...reply(source).content, ...plain.map(text => ({ type: 'text' as const, text }))], details: plain.length ? { taskSourceRead: { taskId: active.taskId, sourceIndex: input.sourceIndex ?? 0 } } : {} };
        }
        if (input.section === 'task') {
          const model = new TaskReadModelProjector().project(new TaskRepository().require(active.taskId));
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ...model, task: { ...model.task, body: page(model.task.body ?? '') }, waits: new TaskRunRepository().listActiveWaits(active.taskId) }) }], details: {} };
        }
        const board = new TaskCollaborationRepository();
        if (input.entryId) {
          const entry = board.get(input.entryId);
          if (entry?.taskId !== active.taskId) throw new Error('Entry does not belong to this Task');
          return { content: [{ type: 'text', text: JSON.stringify({ ok: true, entry }) }], details: {} };
        }
        const limit = input.limit ?? 10;
        const rows = board.list(active.taskId, input.afterSequence ?? 0, limit + 1);
        const entries = rows.slice(0, limit);
        return { content: [{ type: 'text', text: JSON.stringify({ ok: true, entries,
          ...(rows.length > limit ? { nextAfterSequence: entries.at(-1)?.sequence } : {}) }) }], details: {} };
      }
      if (!input.kind || !input.body?.trim()) {
        throw new Error('kind and body are required for post');
      }
      if (input.kind === 'ack' && !input.causationId) {
        throw new Error('causationId is required for ack');
      }
      const result = await createXopcUseTool({ ...deps, getCurrentConversationId: () => conversationId,
        getCurrentAgentId: () => active.agentId }).execute(toolCallId, { mode: 'task', command: 'collaboration_post',
        args: { taskId: active.taskId, kind: input.kind, body: input.body, causationId: input.causationId,
          idempotencyKey: input.idempotencyKey ?? (input.kind === 'ack' ? `ack:${active.agentId}:${input.causationId}` : toolCallId) } }, signal, undefined as never);
      if ((result.details.result as { ok?: boolean; error?: string } | undefined)?.ok === false) {
        throw new Error((result.details.result as { error?: string }).error ?? 'Task collaboration failed');
      }
      return { content: result.content, details: {} };
    } } as AgentTool<typeof Schema>;
}
