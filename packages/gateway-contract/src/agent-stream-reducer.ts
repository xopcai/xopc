import { resolveToolActivity, type ToolActivity } from './tool-activity.js';

export type SharedStreamTextBlock = {
  type: 'text';
  text: string;
  messageId?: string;
};

export type SharedStreamThinkingBlock = {
  type: 'thinking';
  text: string;
  streaming: boolean;
};

export type SharedStreamToolBlock = {
  type: 'tool';
  toolCallId: string;
  name: string;
  status: 'running' | 'done' | 'error';
  activity?: ToolActivity;
  input?: unknown;
  result?: unknown;
  details?: unknown;
  startedAt?: number;
  completedAt?: number;
};

export type SharedStreamMessageBlock =
  | SharedStreamTextBlock
  | SharedStreamThinkingBlock
  | SharedStreamToolBlock;

export type SharedStreamEventInput = {
  event: string;
  payload: Record<string, unknown>;
  runId: string;
  timestamp: number;
};

/** Deduplicate overlapping suffixes when reconnected streams replay partial deltas. */
export function appendStreamTextWithOverlap(base: string, incoming: string): string {
  if (!incoming || base.endsWith(incoming)) return base;
  const max = Math.min(base.length, incoming.length, 512);
  for (let length = max; length > 0; length -= 1) {
    if (base.slice(-length) === incoming.slice(0, length)) {
      return base + incoming.slice(length);
    }
  }
  return base + incoming;
}

function closeThinking(blocks: SharedStreamMessageBlock[]): void {
  const last = blocks.at(-1);
  if (last?.type === 'thinking') last.streaming = false;
}

export function mergeStreamToolDetails(previous: unknown, next: unknown): unknown {
  if (!next || typeof next !== 'object' || Array.isArray(next)) return next;
  const incoming = next as Record<string, unknown>;
  if (typeof incoming.textDelta !== 'string') return next;
  const current = previous && typeof previous === 'object' && !Array.isArray(previous)
    ? (previous as Record<string, unknown>)
    : {};
  return {
    ...current,
    text: appendStreamTextWithOverlap(String(current.text ?? ''), incoming.textDelta),
  };
}

function parseActivity(value: unknown): ToolActivity | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  return value as ToolActivity;
}

function resolveToolId(payload: Record<string, unknown>, fallback: string): string {
  return typeof payload.toolCallId === 'string' && payload.toolCallId ? payload.toolCallId : fallback;
}

function findOrCreateToolBlock(
  blocks: SharedStreamMessageBlock[],
  id: string,
  name: string,
  timestamp: number,
  input?: unknown,
): SharedStreamToolBlock {
  let block = [...blocks].reverse().find(
    (candidate): candidate is SharedStreamToolBlock =>
      candidate.type === 'tool' && candidate.toolCallId === id,
  );
  if (!block) {
    block = {
      type: 'tool',
      toolCallId: id,
      name,
      status: 'running',
      ...(input !== undefined ? { input } : {}),
      activity: resolveToolActivity(name, 'running'),
      startedAt: timestamp,
    };
    blocks.push(block);
  }
  return block;
}

/**
 * Pure, cross-client `run:<runId>` stream block reducer covering assistant text,
 * thinking, tools, shell commands (`command_*`), file patches (`patch_applied`),
 * and code reviews (`review_*`).
 */
export function reduceAgentStreamBlocks(
  currentBlocks: readonly SharedStreamMessageBlock[],
  input: SharedStreamEventInput,
): SharedStreamMessageBlock[] {
  const blocks: SharedStreamMessageBlock[] = currentBlocks.map((block) => ({ ...block }));
  const { event, payload, timestamp } = input;

  if (event === 'assistant_delta' && typeof payload.delta === 'string' && payload.delta) {
    closeThinking(blocks);
    const messageId = typeof payload.messageId === 'string' ? payload.messageId : undefined;
    const last = blocks.at(-1);
    if (last?.type === 'text' && last.messageId === messageId) {
      last.text = appendStreamTextWithOverlap(last.text, payload.delta);
    } else {
      blocks.push({ type: 'text', text: payload.delta, ...(messageId ? { messageId } : {}) });
    }
  } else if (event === 'thinking_delta' && typeof payload.delta === 'string' && payload.delta) {
    const last = blocks.at(-1);
    if (last?.type === 'thinking' && last.streaming) {
      last.text = appendStreamTextWithOverlap(last.text, payload.delta);
    } else {
      blocks.push({ type: 'thinking', text: payload.delta, streaming: true });
    }
  } else if (event === 'thinking_end' || event === 'assistant_message_end') {
    closeThinking(blocks);
  } else if (event === 'tool_start') {
    closeThinking(blocks);
    const name = typeof payload.toolName === 'string' && payload.toolName ? payload.toolName : 'unknown';
    if (name !== 'clarify') {
      const id = resolveToolId(payload, `tool:${blocks.length}`);
      if (!blocks.some((block) => block.type === 'tool' && block.toolCallId === id)) {
        blocks.push({
          type: 'tool',
          toolCallId: id,
          name,
          status: 'running',
          input: payload.args,
          activity: parseActivity(payload.activity) ?? resolveToolActivity(name, 'running'),
          startedAt: timestamp,
        });
      }
    }
  } else if (event === 'tool_update') {
    const id = resolveToolId(payload, '');
    const block = [...blocks].reverse().find(
      (candidate): candidate is SharedStreamToolBlock =>
        candidate.type === 'tool' && (id ? candidate.toolCallId === id : candidate.name === payload.toolName),
    );
    if (block) {
      if (payload.details !== undefined) block.details = mergeStreamToolDetails(block.details, payload.details);
      if (typeof payload.textDelta === 'string' && payload.textDelta) {
        block.details = mergeStreamToolDetails(block.details, { textDelta: payload.textDelta });
      }
    }
  } else if (event === 'tool_end') {
    const name = typeof payload.toolName === 'string' && payload.toolName ? payload.toolName : 'unknown';
    if (name !== 'clarify') {
      const id = resolveToolId(payload, `tool:${blocks.length}`);
      const block = findOrCreateToolBlock(blocks, id, name, timestamp);
      const failed = payload.status === 'error' || payload.status === 'cancelled';
      block.status = failed ? 'error' : 'done';
      block.result = payload.result;
      block.activity =
        parseActivity(payload.activity) ??
        resolveToolActivity(name, failed ? 'failed' : 'completed', payload.result);
      block.completedAt = timestamp;
    }
  } else if (event === 'command_started') {
    closeThinking(blocks);
    const id = resolveToolId(payload, `cmd:${blocks.length}`);
    const command = typeof payload.command === 'string' ? payload.command : '';
    findOrCreateToolBlock(blocks, id, 'exec_command', timestamp, { command, cwd: payload.cwd });
  } else if (event === 'command_output_delta' && typeof payload.delta === 'string' && payload.delta) {
    const id = resolveToolId(payload, '');
    if (id) {
      const block = findOrCreateToolBlock(blocks, id, 'exec_command', timestamp);
      block.details = mergeStreamToolDetails(block.details, { textDelta: payload.delta });
    }
  } else if (event === 'command_completed') {
    const id = resolveToolId(payload, `cmd:${blocks.length}`);
    const block = findOrCreateToolBlock(blocks, id, 'exec_command', timestamp, {
      command: payload.command,
      cwd: payload.cwd,
    });
    const exitCode = typeof payload.exitCode === 'number' ? payload.exitCode : null;
    const failed = Boolean(payload.timedOut) || (exitCode !== null && exitCode !== 0);
    block.status = failed ? 'error' : 'done';
    block.result = { exitCode, durationMs: payload.durationMs, timedOut: payload.timedOut };
    block.activity = resolveToolActivity('exec_command', failed ? 'failed' : 'completed', block.result);
    block.completedAt = timestamp;
  } else if (event === 'patch_applied') {
    closeThinking(blocks);
    const id = resolveToolId(payload, `patch:${blocks.length}`);
    const block = findOrCreateToolBlock(blocks, id, 'apply_patch', timestamp);
    block.status = 'done';
    block.result = {
      changes: payload.changes,
      diff: payload.diff,
      added: payload.added,
      removed: payload.removed,
    };
    block.activity = resolveToolActivity('apply_patch', 'completed', block.result);
    block.completedAt = timestamp;
  } else if (event === 'review_start') {
    closeThinking(blocks);
    const reviewId = typeof payload.reviewId === 'string' && payload.reviewId ? payload.reviewId : `review:${blocks.length}`;
    findOrCreateToolBlock(blocks, reviewId, 'code_review', timestamp, { target: payload.target });
  } else if (event === 'review_delta' && typeof payload.delta === 'string' && payload.delta) {
    const reviewId = typeof payload.reviewId === 'string' ? payload.reviewId : '';
    if (reviewId) {
      const block = findOrCreateToolBlock(blocks, reviewId, 'code_review', timestamp);
      block.details = mergeStreamToolDetails(block.details, { textDelta: payload.delta });
    }
  } else if (event === 'review_end') {
    const reviewId = typeof payload.reviewId === 'string' && payload.reviewId ? payload.reviewId : `review:${blocks.length}`;
    const block = findOrCreateToolBlock(blocks, reviewId, 'code_review', timestamp);
    const failed = payload.status === 'error';
    block.status = failed ? 'error' : 'done';
    if (typeof payload.message === 'string') block.result = { message: payload.message };
    block.activity = resolveToolActivity('code_review', failed ? 'failed' : 'completed', block.result);
    block.completedAt = timestamp;
  }

  return blocks;
}

export function finalizeAgentStreamBlocks(
  blocks: readonly SharedStreamMessageBlock[],
  failed = false,
): SharedStreamMessageBlock[] {
  return blocks.map((block): SharedStreamMessageBlock => {
    if (block.type === 'thinking') {
      return { ...block, text: block.text.trim(), streaming: false };
    }
    if (block.type === 'tool' && block.status === 'running') {
      return {
        ...block,
        status: failed ? 'error' : 'done',
        activity: resolveToolActivity(block.name, failed ? 'failed' : 'completed'),
      };
    }
    return { ...block };
  });
}
