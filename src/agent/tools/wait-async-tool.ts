import { Type, type Static } from '@sinclair/typebox';
import type { AgentTool, AgentToolResult } from '@earendil-works/pi-agent-core';

import {
  asyncHandleRegistry,
  isTerminalAsyncStatus,
  type AsyncHandleRegistry,
  type AsyncHandleSnapshot,
  type WaitAsyncResult,
} from '../async-handles/registry.js';
import { getEmbeddedCommandYieldSignal } from '../embedded/runs.js';

const WaitAsyncSchema = Type.Object({
  action: Type.Optional(Type.Union([
    Type.Literal('wait'),
    Type.Literal('status'),
    Type.Literal('list'),
    Type.Literal('cancel'),
  ], {
    description: 'Operation to perform. Defaults to "wait". Use "status" to inspect handles without waiting, "list" to list active and recent handles, or "cancel" to stop running handle(s).',
  })),
  handleIds: Type.Optional(Type.Array(Type.String({ minLength: 1 }), {
    maxItems: 32,
    description: 'Specific handle IDs (from background exec_command, managed_job, or background delegate_subagent). Omit on wait/list to target all handles in this conversation.',
  })),
  wakeOn: Type.Optional(Type.Union([
    Type.Literal('any'),
    Type.Literal('all'),
  ], {
    description: 'For action="wait": "any" (default) returns as soon as any handle settles; "all" waits until every target handle settles, user steers, or timeout elapses.',
  })),
  timeoutSeconds: Type.Optional(Type.Number({
    minimum: 0,
    maximum: 120,
    description: 'Maximum seconds to wait (default 30, max 120). Returns immediately on handle completion or user steer.',
  })),
}, { additionalProperties: false });

export type WaitAsyncInput = Static<typeof WaitAsyncSchema>;

function formatHandleLine(handle: AsyncHandleSnapshot): string {
  const sec = (handle.durationMs / 1000).toFixed(1);
  const header = `- [${handle.kind}] ${handle.id} (${handle.status}, ${sec}s): ${handle.label}`;
  if (handle.status === 'running') {
    return handle.summary ? `${header}\n  ${handle.summary}` : header;
  }
  const body = handle.summary ?? handle.error;
  return body ? `${header}\n${body}` : header;
}

function formatWaitResultText(res: WaitAsyncResult): string {
  const lines: string[] = [
    `wait_async wakeReason=${res.wakeReason} (elapsed ${(res.elapsedMs / 1000).toFixed(1)}s, settled=${res.settled.length}, running=${res.running.length})`,
  ];
  if (res.settled.length > 0) {
    lines.push('', 'Settled handles:');
    for (const item of res.settled) {
      lines.push(formatHandleLine(item));
    }
  }
  if (res.running.length > 0) {
    lines.push('', 'Still running:');
    for (const item of res.running) {
      lines.push(formatHandleLine(item));
    }
  }
  if (res.missing?.length) {
    lines.push('', `Missing handle IDs: ${res.missing.join(', ')}`);
  }
  return lines.join('\n');
}

export interface CreateWaitAsyncToolOptions {
  registry?: AsyncHandleRegistry;
  getYieldSignal?: () => AbortSignal | undefined;
}

export function createWaitAsyncTool(
  workspace: string,
  getConversationId: () => string | undefined,
  options?: CreateWaitAsyncToolOptions,
): AgentTool {
  const registry = options?.registry ?? asyncHandleRegistry();
  const getYieldSignal = options?.getYieldSignal ?? getEmbeddedCommandYieldSignal;

  return {
    name: 'wait_async',
    label: 'Wait for Async Handles',
    description: [
      'Event-driven wait, status inspection, listing, and cancellation for background handles (yielded exec_command, managed_job, and background delegate_subagent runs).',
      'Call without arguments or with handleIds when you have no other independent work left and want to pause until background work finishes.',
      'Returns immediately when a handle finishes, when the user steers, or when timeoutSeconds elapses.',
    ].join(' '),
    parameters: WaitAsyncSchema,
    supportsParallel: true,
    mutatesWorkspace: false,
    mutationScope: 'none',
    idempotent: false,
    async execute(
      _toolCallId: string,
      input: WaitAsyncInput,
      signal?: AbortSignal,
    ): Promise<AgentToolResult<Record<string, unknown>>> {
      const owner = getConversationId() ?? workspace;
      const action = input.action ?? 'wait';

      if (action === 'list') {
        const handles = registry.list(owner);
        const running = handles.filter((item) => item.status === 'running');
        const settled = handles.filter((item) => isTerminalAsyncStatus(item.status));
        if (settled.length > 0) {
          registry.acknowledge(owner, settled.map((item) => item.id));
        }
        const text = handles.length === 0
          ? 'No async handles found for this conversation.'
          : [
              `Async handles (running=${running.length}, settled=${settled.length}):`,
              ...handles.map(formatHandleLine),
            ].join('\n');
        return {
          content: [{ type: 'text', text }],
          details: { action, running, settled, handles },
        };
      }

      if (action === 'status') {
        const ids = input.handleIds?.length ? [...new Set(input.handleIds)] : undefined;
        const found: AsyncHandleSnapshot[] = [];
        const missing: string[] = [];
        if (ids) {
          for (const id of ids) {
            const snap = registry.get(owner, id);
            if (snap) found.push(snap);
            else missing.push(id);
          }
        } else {
          found.push(...registry.list(owner));
        }
        const settledIds = found.filter((item) => isTerminalAsyncStatus(item.status)).map((item) => item.id);
        if (settledIds.length > 0) {
          registry.acknowledge(owner, settledIds);
        }
        const text = found.length === 0
          ? (missing.length > 0 ? `Handles not found: ${missing.join(', ')}` : 'No async handles found.')
          : [
              ...found.map(formatHandleLine),
              ...(missing.length > 0 ? [`Missing handle IDs: ${missing.join(', ')}`] : []),
            ].join('\n');
        return {
          content: [{ type: 'text', text }],
          details: { action, handles: found, ...(missing.length > 0 ? { missing } : {}) },
        };
      }

      if (action === 'cancel') {
        const ids = input.handleIds?.length
          ? [...new Set(input.handleIds)]
          : registry.listRunning(owner).map((item) => item.id);
        const cancelled: AsyncHandleSnapshot[] = [];
        const missing: string[] = [];
        for (const id of ids) {
          const snap = await registry.cancel(owner, id);
          if (snap) cancelled.push(snap);
          else missing.push(id);
        }
        const text = cancelled.length === 0
          ? (missing.length > 0 ? `Handles not found: ${missing.join(', ')}` : 'No running async handles to cancel.')
          : [
              `Cancelled ${cancelled.length} handle(s):`,
              ...cancelled.map(formatHandleLine),
              ...(missing.length > 0 ? [`Missing handle IDs: ${missing.join(', ')}`] : []),
            ].join('\n');
        return {
          content: [{ type: 'text', text }],
          details: { action, cancelled, ...(missing.length > 0 ? { missing } : {}) },
        };
      }

      const timeoutMs = input.timeoutSeconds !== undefined ? input.timeoutSeconds * 1000 : 30_000;
      const waitResult = await registry.wait(owner, {
        handleIds: input.handleIds,
        wakeOn: input.wakeOn ?? 'any',
        timeoutMs,
        signal,
        yieldSignal: getYieldSignal(),
      });
      return {
        content: [{ type: 'text', text: formatWaitResultText(waitResult) }],
        details: waitResult as unknown as Record<string, unknown>,
      };
    },
  } as AgentTool;
}
