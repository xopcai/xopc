import { isAutoReplaySafeTool, PURE_READ_ONLY_TOOLS } from './tool-side-effect.js';
import { listUnresolvedToolJournalEntries } from '../../storage/sqlite/tool-execution-journal-repository.js';

export const ACCEPTANCE_REPAIR_READ_TOOLS: ReadonlySet<string> = new Set([
  ...PURE_READ_ONLY_TOOLS,
  'task_collaboration',
  'publish_task_result',
]);

// A missing result can be retried only for tools with no external write operation.
export const RECOVERY_READ_TOOLS: ReadonlySet<string> = PURE_READ_ONLY_TOOLS;

export type UnconfirmedToolEffect = {
  cause: 'aborted_turn' | 'failed_tool' | 'missing_tool_result';
  toolCallId?: string;
  toolName?: string;
};

type RecoveryOptions = {
  allowFailedReadTools?: ReadonlySet<string>;
  allowMissingReadTools?: ReadonlySet<string>;
  /** Custom predicate allowing restart-safe / self-reconcilable tool calls based on name & args. */
  isAutoResumableToolCall?: (call: {
    toolCallId?: string;
    toolName?: string;
    arguments?: Record<string, unknown>;
  }) => boolean;
  /** Allow failed tool results from earlier rounds that a later completed assistant turn already consumed. */
  allowAcknowledgedFailedTools?: boolean;
  /** Allow earlier aborted assistant messages that a later completed assistant turn already superseded. */
  allowSupersededAbortedTurns?: boolean;
};

export function findUnconfirmedToolEffect(rows: readonly unknown[], options?: RecoveryOptions): UnconfirmedToolEffect | undefined {
  const messages = rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object');
  const turnMessages = messages.slice(Math.max(0, messages.findLastIndex(item => item.role === 'user')));
  const lastCompletedAssistantIndex = turnMessages.findLastIndex(
    item => item.role === 'assistant' && item.stopReason !== 'error' && item.stopReason !== 'aborted',
  );
  const pending = new Map<string, { name?: string; arguments?: Record<string, unknown> }>();
  for (let index = 0; index < turnMessages.length; index++) {
    const message = turnMessages[index]!;
    if (message.role === 'assistant') {
      if (message.stopReason === 'aborted') {
        const meta = message.metadata as Record<string, unknown> | undefined;
        if (meta?.interruptedByRestart === true) continue;
        if (options?.allowSupersededAbortedTurns && index < lastCompletedAssistantIndex) continue;
        return { cause: 'aborted_turn' };
      }
      if (message.stopReason === 'error') continue;
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === 'toolCall' && typeof block.id === 'string') pending.set(block.id, block);
      }
    } else if (message.role === 'toolResult') {
      // A synthesized or failed result cannot prove that an external effect did not occur.
      const recordedReplay = Array.isArray(message.content) && message.content.some(block => block?.type === 'text'
        && typeof block.text === 'string' && block.text.startsWith('This operation already completed before recovery.'));
      const call = typeof message.toolCallId === 'string' ? pending.get(message.toolCallId) : undefined;
      // Collaboration also posts messages and can materialize files. Only exempt the original read call.
      const readOnly = options?.allowFailedReadTools?.has(String(message.toolName))
        && (message.toolName !== 'task_collaboration' || (call?.name === message.toolName
          && call.arguments?.command === 'get'
          && (call.arguments.materialize === undefined || call.arguments.materialize === false)));
      const autoResumable = options?.isAutoResumableToolCall?.({
        toolCallId: typeof message.toolCallId === 'string' ? message.toolCallId : undefined,
        toolName: typeof message.toolName === 'string' ? message.toolName : call?.name,
        arguments: call?.arguments,
      }) === true;
      const acknowledged = options?.allowAcknowledgedFailedTools === true && index < lastCompletedAssistantIndex;
      if (message.isError && !recordedReplay && !readOnly && !autoResumable && !acknowledged) {
        return { cause: 'failed_tool',
          ...(typeof message.toolCallId === 'string' ? { toolCallId: message.toolCallId } : {}),
          ...(typeof message.toolName === 'string' ? { toolName: message.toolName } : {}),
        };
      }
      if (typeof message.toolCallId === 'string') pending.delete(message.toolCallId);
    }
  }
  for (const [toolCallId, call] of pending) {
    if (call.name && options?.allowMissingReadTools?.has(call.name)) continue;
    if (options?.isAutoResumableToolCall?.({
      toolCallId,
      toolName: call.name,
      arguments: call.arguments,
    }) === true) continue;
    return { cause: 'missing_tool_result', toolCallId, ...(call.name ? { toolName: call.name } : {}) };
  }
  return undefined;
}

/** Check SQLite two-phase tool execution journal for any in-flight non-replay-safe tool call. */
export function findUnconfirmedJournalEffect(params: {
  conversationId: string;
  transcriptId?: string;
  runId?: string;
}): UnconfirmedToolEffect | undefined {
  const unresolved = listUnresolvedToolJournalEntries(params);
  for (const entry of unresolved) {
    if (isAutoReplaySafeTool(entry.sideEffectLevel)) continue;
    return {
      cause: 'missing_tool_result',
      toolCallId: entry.toolCallId,
      toolName: entry.toolName,
    };
  }
  return undefined;
}

export function canResumeAfterModelFailure(rows: readonly unknown[], options?: RecoveryOptions): boolean {
  return findUnconfirmedToolEffect(rows, options) === undefined;
}
