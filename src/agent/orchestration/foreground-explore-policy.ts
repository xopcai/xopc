import { createLogger } from '../../utils/logger.js';
import { dataOperationCalls } from '../data-acquisition/schema.js';
import type { AgentTurnPolicy } from './agent-turn-policy.js';

const log = createLogger('ForegroundExplorePolicy');

/** Fast local read-only tools are exempt from foreground exploration budgets. */
export const FOREGROUND_LOCAL_READ_EXEMPT_TOOLS: ReadonlySet<string> = new Set([
  'read_file',
  'list_dir',
  'list_directory',
  'find',
  'grep',
  'repository_search',
  'review_workspace',
  'code_intelligence',
  'language_diagnostics',
  'memory_search',
  'memory_get',
  'knowledge_search',
  'knowledge_get',
  'user_context_search',
  'user_context_get',
  'read_task_result',
  'session_status',
  'session_search',
  'session_recall',
  'skills_list',
  'skill_view',
  'tool_manual',
  'tool_search',
  'capability_catalog',
  'product_search',
]);

/** Slow external exploration tools counted toward the Personal foreground budget. */
const FOREGROUND_COUNTED_EXPLORE_TOOLS: ReadonlySet<string> = new Set([
  'web_search',
  'web_fetch',
  'web_extract',
  'fetch_text',
  'exec_command',
  'browser_use',
  'xopc_tool_execute',
]);

const BROWSER_ALWAYS_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  'request_user',
  'close',
]);

export interface ForegroundExplorePolicyOptions {
  conversationId?: string;
  preferZh?: boolean;
  /** Number of turns containing slow exploration tools before nudging convergence/delegation. */
  softExploreTurns?: number;
  /** Max turns containing slow exploration tools before blocking further slow exploration. */
  hardExploreTurns?: number;
  /** Max cumulative wall time (ms) spent executing slow exploration tools before hard cap. */
  hardExploreDurationMs?: number;
  /** When true, interactive browser_use sessions are exempt from the hard exploration cap. */
  exemptInteractiveBrowser?: boolean;
  now?: () => number;
}

export interface ForegroundExploreSnapshot {
  exploreTurns: number;
  exploreDurationMs: number;
  softNudgeSent: boolean;
  hardCapReached: boolean;
  hardCapReason?: 'turns' | 'duration';
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const DATA_BATCH_SLOW_KINDS: ReadonlySet<string> = new Set([
  'web_search',
  'web_fetch',
  'external_read',
]);

const DATA_BATCH_SLOW_SUBTOOLS: ReadonlySet<string> = new Set([
  'web_search',
  'web_fetch',
  'web_extract',
  'fetch_text',
  'browser_use',
  'xopc_tool_execute',
]);

export function isCountedForegroundExploreTool(
  toolName: string,
  args: unknown,
  options: { exemptInteractiveBrowser?: boolean } = {},
): boolean {
  if (FOREGROUND_LOCAL_READ_EXEMPT_TOOLS.has(toolName)) {
    return false;
  }
  if (toolName === 'data_batch') {
    const rawOps = asRecord(args).operations;
    if (Array.isArray(rawOps) && rawOps.some((op) => {
      const kind = asRecord(op).kind;
      return typeof kind === 'string' && DATA_BATCH_SLOW_KINDS.has(kind);
    })) {
      return true;
    }
    try {
      const subCalls = dataOperationCalls(args);
      return subCalls.some((call) => DATA_BATCH_SLOW_SUBTOOLS.has(call.name) || call.name.startsWith('mcp__'));
    } catch {
      return false;
    }
  }
  if (toolName === 'browser_use') {
    const record = asRecord(args);
    const action = typeof record.action === 'string' ? record.action.trim().toLowerCase() : '';
    if (BROWSER_ALWAYS_ALLOWED_ACTIONS.has(action)) {
      return false;
    }
    if (options.exemptInteractiveBrowser && record.browserTarget === 'chrome') {
      return false;
    }
    return true;
  }
  if (FOREGROUND_COUNTED_EXPLORE_TOOLS.has(toolName)) {
    return true;
  }
  if (toolName.startsWith('mcp__')) {
    return true;
  }
  return false;
}

/**
 * Foreground latency guardrail for Personal AI main conversations.
 *
 * Counts only slow external exploration tools (web, shell, remote MCP/connectors,
 * automated browser) while exempting fast local read-only file/memory tools,
 * `delegate_task`, `clarify`, and browser user handoff/close actions.
 */
export function createForegroundExplorePolicy(
  options: ForegroundExplorePolicyOptions = {},
): AgentTurnPolicy & { snapshot: () => ForegroundExploreSnapshot } {
  const softExploreTurns = Math.max(1, options.softExploreTurns ?? 2);
  const hardExploreTurns = Math.max(softExploreTurns, options.hardExploreTurns ?? 5);
  const hardExploreDurationMs = Math.max(1_000, options.hardExploreDurationMs ?? 28_000);
  const exemptInteractiveBrowser = options.exemptInteractiveBrowser ?? true;
  const now = options.now ?? Date.now;

  let exploreTurns = 0;
  let exploreDurationMs = 0;
  let currentTurnCompletedExplore = false;
  let softNudgeSent = false;
  let hardCapReached = false;
  let hardCapReason: 'turns' | 'duration' | undefined;
  let pendingContinuation: string | undefined;
  const inFlightExploreStarts = new Map<string, number>();

  const checkHardCap = (): 'turns' | 'duration' | undefined => {
    if (hardCapReason) return hardCapReason;
    if (exploreTurns >= hardExploreTurns) {
      hardCapReached = true;
      hardCapReason = 'turns';
      return hardCapReason;
    }
    if (exploreDurationMs >= hardExploreDurationMs) {
      hardCapReached = true;
      hardCapReason = 'duration';
      return hardCapReason;
    }
    return undefined;
  };

  return {
    reset() {
      exploreTurns = 0;
      exploreDurationMs = 0;
      currentTurnCompletedExplore = false;
      softNudgeSent = false;
      hardCapReached = false;
      hardCapReason = undefined;
      pendingContinuation = undefined;
      inFlightExploreStarts.clear();
    },

    snapshot(): ForegroundExploreSnapshot {
      return {
        exploreTurns,
        exploreDurationMs,
        softNudgeSent,
        hardCapReached,
        ...(hardCapReason ? { hardCapReason } : {}),
      };
    },

    async beforeToolCall(context, signal) {
      signal?.throwIfAborted();
      if (!isCountedForegroundExploreTool(context.toolCall.name, context.args, { exemptInteractiveBrowser })) {
        return undefined;
      }

      const capReason = checkHardCap();
      if (capReason) {
        log.info(
          {
            conversationId: options.conversationId,
            toolName: context.toolCall.name,
            exploreTurns,
            exploreDurationMs,
            capReason,
          },
          `Blocked slow foreground exploration tool ${context.toolCall.name} after reaching ${capReason} cap`,
        );
        return {
          block: true,
          reason: options.preferZh
            ? `前台耗时探索已达上限（${exploreTurns} 轮 / ${Math.round(exploreDurationMs / 1000)}s）。请直接基于已有信息简短回复用户，或立即调用 delegate_task(command="submit") 交由后台完成（本地快读与 clarify 仍可使用）。`
            : `Foreground slow-exploration budget reached (${exploreTurns} turns / ${Math.round(exploreDurationMs / 1000)}s). Reply concisely with what you already know, or immediately call delegate_task(command="submit") to hand off heavy work to the background (fast local reads and clarify remain available).`,
        };
      }

      inFlightExploreStarts.set(context.toolCall.id, now());
      return undefined;
    },

    async afterToolCall(context) {
      const startedAt = inFlightExploreStarts.get(context.toolCall.id);
      if (startedAt !== undefined) {
        inFlightExploreStarts.delete(context.toolCall.id);
        currentTurnCompletedExplore = true;
        exploreDurationMs += Math.max(0, now() - startedAt);
        checkHardCap();
      }
      return undefined;
    },

    shouldStopAfterTurn(context) {
      // Clear any entries whose calls were blocked downstream (pi skips afterToolCall for blocked calls).
      inFlightExploreStarts.clear();
      if (currentTurnCompletedExplore) {
        exploreTurns += 1;
        currentTurnCompletedExplore = false;
      }
      const cap = checkHardCap();
      if (!cap && !softNudgeSent && exploreTurns >= softExploreTurns && context.toolResults.length > 0) {
        softNudgeSent = true;
        pendingContinuation = options.preferZh
          ? `已连续进行了 ${exploreTurns} 轮前台外部探索。如果还需较长调查或多步操作，请尽快收敛回复或直接调用 delegate_task(command="submit") 转交后台，以保持主对话响应流畅。`
          : `You have completed ${exploreTurns} foreground external exploration turns. If substantial work remains, converge now or call delegate_task(command="submit") to move it to the background and keep this conversation responsive.`;
      }
      return false;
    },

    takeContinuationMessage() {
      const message = pendingContinuation;
      pendingContinuation = undefined;
      return message;
    },
  };
}
