import { isAutoReplaySafeTool, isReadOnlyTool, PURE_READ_ONLY_TOOLS } from './tool-side-effect.js';
import { listUnresolvedToolJournalEntries } from '../../storage/sqlite/tool-execution-journal-repository.js';

export const ACCEPTANCE_REPAIR_READ_TOOLS: ReadonlySet<string> = new Set([
  ...PURE_READ_ONLY_TOOLS,
  'task_collaboration',
  'exec_command',
  'xopc_use',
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

/**
 * Host-authored error prefixes/suffixes that prove a tool's `execute()` was never invoked
 * (e.g., output-token truncation, unknown tool name, schema validation failure, or a
 * pre-execution policy/budget/outbox block). These carry zero unconfirmed side effects.
 */
const HOST_UNEXECUTED_TOOL_ERROR_PATTERNS: readonly RegExp[] = [
  /^Tool call "[^\n"]*" was not executed: the response hit the output token limit\b/i,
  /^Tool [^\n]+ not found$/i,
  /^Validation failed for tool "/i,
  /^(?:Approval|User input|Secret input) required\. This operation has not executed\.$/,
  /^tool_loop_circuit_open:/,
  /^Tool is outside (?:this execution scope|the delegated capability set)\.$/,
  /^(?:Task|Sub-agent) budget (?:reached|exhausted)\b/,
  /^Task is in final Closing phase\b/,
  /^Finalize tool call limit reached; output your concise closing summary now\.$/,
  /^任务预算已达/,
  /^任务已进入最终收口阶段/,
  /^最终发布工具调用已达上限，请直接输出收口总结。$/,
  /^Blocked by (?:overnight task contract forbidden policy|task delegation policy)\b/,
  /^(?:Run or parent execution is no longer active|Task is no longer active \([^)]+\)|TaskRun is \w+|Task assignment epoch changed \([^)]+\)|Task was reassigned to another session); (?:stale executor )?side-effect tool execution blocked\.$/,
  /^[a-zA-Z0-9_.:-]+ exceeded its per-turn call limit(?: \(\d+\/\d+\))?\.$/,
  /^\{"staged":true,"outboxId":"/,
];

function isUnexecutedToolErrorResult(message: Record<string, unknown>, truncatedByLength?: boolean): boolean {
  if (!Array.isArray(message.content)) return false;
  const textBlocks = message.content
    .filter((block): block is { type: 'text'; text: string } => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text.trim())
    .filter(Boolean);
  if (textBlocks.length === 0) return false;
  if (truncatedByLength && textBlocks.some((text) => /\bwas not executed\b/i.test(text))) {
    return true;
  }
  return textBlocks.some((text) => HOST_UNEXECUTED_TOOL_ERROR_PATTERNS.some((pattern) => pattern.test(text)));
}

function isSafeFailedRead(
  message: Record<string, unknown>,
  call: { name?: string; arguments?: Record<string, unknown> } | undefined,
  allowed?: ReadonlySet<string>,
): boolean {
  const name = message.toolName;
  if (typeof name !== 'string' || !allowed?.has(name) || (call && call.name !== name)) return false;
  const args = call?.arguments;
  if (name === 'exec_command') {
    if (!args || (args.action !== undefined && args.action !== 'run')) return false;
    const details = message.details;
    if (details && typeof details === 'object' && 'status' in details && details.status === 'blocked') return true;
    // Recovery needs stronger evidence than a shell command prefix. Only accept plain file reads.
    const cmd = args.cmd;
    return typeof cmd === 'string' && /^(?:cat|ls|head|tail|wc|pwd)(?:[ \t]+[\w./-]+)*$/u.test(cmd)
      && isReadOnlyTool(name, args);
  }
  if (name === 'task_collaboration' && args?.command === 'get' && args.section === 'source' && args.materialize === true) {
    // The handoff validator rejects this selection before opening the destination.
    return Array.isArray(message.content) && message.content.length === 1 && message.content[0]?.type === 'text'
      && message.content[0].text === 'Materialization requires a selected file or published result artifact; use read for result body text';
  }
  return isReadOnlyTool(name, args);
}

export function findUnconfirmedToolEffect(rows: readonly unknown[], options?: RecoveryOptions): UnconfirmedToolEffect | undefined {
  const messages = rows.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object');
  const turnMessages = messages.slice(Math.max(0, messages.findLastIndex(item => item.role === 'user')));
  const lastCompletedAssistantIndex = turnMessages.findLastIndex(
    item => item.role === 'assistant' && item.stopReason !== 'error' && item.stopReason !== 'aborted',
  );
  const pending = new Map<string, { name?: string; arguments?: Record<string, unknown>; truncatedByLength?: boolean }>();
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
      const truncatedByLength = message.stopReason === 'length';
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === 'toolCall' && typeof block.id === 'string') {
          pending.set(block.id, { ...block, truncatedByLength });
        }
      }
    } else if (message.role === 'toolResult') {
      // A synthesized or failed result cannot prove that an external effect did not occur,
      // unless the host explicitly rejected or truncated the call before execution.
      const recordedReplay = Array.isArray(message.content) && message.content.some(block => block?.type === 'text'
        && typeof block.text === 'string' && block.text.startsWith('This operation already completed before recovery.'));
      const call = typeof message.toolCallId === 'string' ? pending.get(message.toolCallId) : undefined;
      const notExecuted = isUnexecutedToolErrorResult(message, call?.truncatedByLength);
      const readOnly = isSafeFailedRead(message, call, options?.allowFailedReadTools);
      const autoResumable = options?.isAutoResumableToolCall?.({
        toolCallId: typeof message.toolCallId === 'string' ? message.toolCallId : undefined,
        toolName: typeof message.toolName === 'string' ? message.toolName : call?.name,
        arguments: call?.arguments,
      }) === true;
      const acknowledged = options?.allowAcknowledgedFailedTools === true && index < lastCompletedAssistantIndex;
      if (message.isError && !recordedReplay && !notExecuted && !readOnly && !autoResumable && !acknowledged) {
        return { cause: 'failed_tool',
          ...(typeof message.toolCallId === 'string' ? { toolCallId: message.toolCallId } : {}),
          ...(typeof message.toolName === 'string' ? { toolName: message.toolName } : {}),
        };
      }
      if (typeof message.toolCallId === 'string') pending.delete(message.toolCallId);
    }
  }
  for (const [toolCallId, call] of pending) {
    if (call.truncatedByLength) continue;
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
