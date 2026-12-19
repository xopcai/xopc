import type { AgentTurnPolicy, AgentTurnPolicyOptions } from './agent-turn-policy.js';

export const DELEGATION_BUDGETS = {
  light: { maxToolCalls: 15, maxTotalTokens: 50_000, timeoutMs: 120_000 },
  standard: { maxToolCalls: 30, maxTotalTokens: 100_000, timeoutMs: 300_000 },
  deep: { maxToolCalls: 80, maxTotalTokens: 350_000, timeoutMs: 900_000 },
} as const;

/** Prompt cache reads typically cost ~10% of uncached tokens; discount them so cached turns do not prematurely exhaust subagent budgets. */
export const CACHE_READ_BUDGET_WEIGHT = 0.1;

export interface DelegationTokenUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
}

/**
 * Compute cache-adjusted effective budget tokens for a single model turn.
 * Uncached input, cache writes, and output count at 1.0x; cache reads count at `CACHE_READ_BUDGET_WEIGHT` (0.1x).
 */
export function computeEffectiveDelegationTokens(usage: DelegationTokenUsage | undefined): {
  effective: number;
  raw: number;
  cacheRead: number;
} {
  if (!usage) return { effective: 0, raw: 0, cacheRead: 0 };
  const input = Math.max(0, usage.input ?? 0);
  const output = Math.max(0, usage.output ?? 0);
  const cacheRead = Math.max(0, usage.cacheRead ?? 0);
  const cacheWrite = Math.max(0, usage.cacheWrite ?? 0);
  const raw = typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens)
    ? Math.max(0, usage.totalTokens)
    : input + output + cacheRead + cacheWrite;
  if (cacheRead <= 0) {
    return { effective: raw, raw, cacheRead: 0 };
  }
  const nonCacheRead = typeof usage.totalTokens === 'number' && Number.isFinite(usage.totalTokens) && raw >= cacheRead
    ? raw - cacheRead
    : input + cacheWrite + output;
  const effective = nonCacheRead + Math.ceil(cacheRead * CACHE_READ_BUDGET_WEIGHT);
  return { effective, raw, cacheRead };
}

export type DelegationBudgetTier = keyof typeof DELEGATION_BUDGETS;
export type DelegationStopReason = 'completed' | 'needs_user' | 'tool_calls' | 'total_tokens' | 'model_turns'
  | 'no_progress' | 'tool_failures' | 'timeout' | 'deadline_exceeded' | 'user_cancelled' | 'parent_cancelled' | 'gateway_restart' | 'provider_error' | 'cancelled' | 'parent_policy' | 'credit_budget' | 'runtime_error' | 'verification';

export function resolveDelegationBudget(tier: DelegationBudgetTier = 'standard', maxIterations?: number, timeoutMs?: number) {
  const preset = DELEGATION_BUDGETS[tier];
  return { tier, limits: {
    maxToolCalls: Math.min(80, Math.max(1, Math.floor(maxIterations ?? preset.maxToolCalls))),
    maxTotalTokens: preset.maxTotalTokens,
    maxModelTurns: Math.min(80, Math.max(1, Math.floor(maxIterations ?? preset.maxToolCalls))) + 1,
    maxToolFailures: 5,
    timeoutMs: Math.min(timeoutMs ?? preset.timeoutMs, preset.timeoutMs),
    handoffReserveMs: Math.floor(Math.min(timeoutMs ?? preset.timeoutMs, preset.timeoutMs) * 0.2),
  } };
}

/** Reserve the last 20% for one tool-free handoff, without bypassing hard limits. */
export function createDelegationBudgetPolicy(budget: ReturnType<typeof resolveDelegationBudget>,
  options: { isComplete?: () => boolean; authorizeToolCall?: AgentTurnPolicyOptions['authorizeToolCall']; finalizeFromEvidence?: boolean },
  now = Date.now) {
  const startedAt = now();
  const usage = { toolCalls: 0, totalTokens: 0, rawTotalTokens: 0, cacheReadTokens: 0, modelTurns: 0, toolFailures: 0, elapsedMs: 0 };
  const limits = budget.limits;
  let stopReason: DelegationStopReason | undefined;
  let stopMessage: string | undefined;
  let handoffReason: DelegationStopReason | undefined;
  let handoffRequested = false;
  let continuation: string | undefined;
  let handoffRequestStarted = false;
  let lastRequestTokens = 0;
  let browserNoticeSent = false;
  const reasonAt = (ratio: number): DelegationStopReason | undefined => {
    if (usage.totalTokens >= limits.maxTotalTokens * ratio) return 'total_tokens';
    if (now() - startedAt >= limits.timeoutMs * ratio) return 'timeout';
    if (usage.toolCalls >= limits.maxToolCalls * ratio) return 'tool_calls';
    if (usage.modelTurns >= limits.maxModelTurns * ratio) return 'model_turns';
    if (usage.toolFailures >= limits.maxToolFailures * ratio) return 'tool_failures';
    return undefined;
  };
  const requestHandoff = (reason: DelegationStopReason) => {
    if (handoffRequested) return;
    handoffReason = reason;
    handoffRequested = true;
    continuation = handoff();
  };
  const handoff = () => (handoffReason === 'no_progress'
    ? 'Repeated actions returned no new evidence.'
    : `Delegation budget is approaching its ${handoffReason} limit.`) + ` Do not call more tools. ${options.finalizeFromEvidence
    ? 'Return the final answer in the format requested by the task. Report success only if prior browser evidence already confirms every requested outcome. Otherwise report confirmed progress, the unresolved requirement, and the next step.'
    : 'Return a concise handoff now: findings with file/line or source evidence, incomplete work, and precise next steps (including unread ranges). Do not claim the task is complete.'}`;
  const policy: AgentTurnPolicy = {
    reset() {},
    beforeModelRequest(signal) {
      signal?.throwIfAborted();
      const hard = reasonAt(1);
      if (hard || stopReason) {
        stopReason ??= hard;
        return stopMessage ?? `Delegation stopped: ${stopReason}.`;
      }
      if (handoffRequested) {
        if (handoffRequestStarted) {
          stopReason = handoffReason;
          return 'Delegation handoff already attempted; no additional model request is permitted.';
        }
        handoffRequestStarted = true;
      }
      return undefined;
    },
    async beforeToolCall(context, signal) {
      signal?.throwIfAborted();
      if (options.isComplete?.()) return { block: true, reason: 'The delegated result is already complete.' };
      const hard = reasonAt(1);
      if (hard) {
        stopReason = hard;
        return { block: true, terminate: true, reason: `Sub-agent budget exhausted: ${hard}.` };
      }
      if (now() - startedAt >= limits.timeoutMs * 0.8) requestHandoff('timeout');
      if (handoffRequested && (context.toolCall.name !== 'research_checkpoint' || handoffRequestStarted)) return { block: true, reason: handoff() };
      // The generic turn policy expands data_batch into its individual operations.
      if (context.toolCall.name !== 'data_batch' && context.toolCall.name !== 'research_checkpoint') usage.toolCalls++;
      const decision = await options.authorizeToolCall?.(context, signal);
      if (decision?.block && decision.terminate) { stopReason = 'parent_policy'; stopMessage = decision.reason; }
      return decision;
    },
    async afterToolCall(context) { if (context.isError) usage.toolFailures++; return undefined; },
    shouldStopAfterTurn(context) {
      usage.modelTurns++;
      if (options.isComplete?.()) return true;
      const hard = reasonAt(1);
      if (hard || stopReason) { stopReason ??= hard; return true; }
      if (handoffRequestStarted) { stopReason = handoffReason; return true; }
      if (handoffRequested) return false;
      // Leave room for a final answer when another tool turn would consume the reserve.
      const reserve = options.finalizeFromEvidence && usage.totalTokens >= limits.maxTotalTokens * 0.6
        && usage.totalTokens + 2 * lastRequestTokens >= limits.maxTotalTokens;
      const near = reasonAt(0.8) ?? (reserve ? 'total_tokens' : undefined);
      if (near && context.toolResults.length) {
        requestHandoff(near);
      } else if (options.finalizeFromEvidence && !browserNoticeSent && context.toolResults.length
        && usage.totalTokens >= limits.maxTotalTokens * 0.45
        && usage.totalTokens + 3 * lastRequestTokens >= limits.maxTotalTokens * 0.8) {
        // One advisory before the tool-free handoff. Do not reserve, waive or reprice any tokens.
        browserNoticeSent = true;
        continuation = 'Browser budget is nearing the tool cutoff. Use the shortest grounded path. '
          + 'For an authorized edit, leave room to verify the result. Never repeat a write to check it. '
          + 'If the evidence is sufficient, return the requested output now. Keep the original response format.';
      }
      return false;
    },
    takeContinuationMessage() { const message = continuation; continuation = undefined; return message; },
    stopReason: () => !stopReason && options.isComplete?.() ? 'completed' : 'limit',
  };
  return { policy, requestHandoff,
    remainingMs: () => Math.max(0, limits.timeoutMs - (now() - startedAt)),
    researchRemainingMs: () => Math.max(0, limits.timeoutMs - limits.handoffReserveMs - (now() - startedAt)),
    addTokens(tokens: number | DelegationTokenUsage) {
      if (typeof tokens === 'number') {
        const clamped = Math.max(0, tokens);
        lastRequestTokens = clamped;
        usage.totalTokens += clamped;
        usage.rawTotalTokens += clamped;
        return;
      }
      const { effective, raw, cacheRead } = computeEffectiveDelegationTokens(tokens);
      lastRequestTokens = effective;
      usage.totalTokens += effective;
      usage.rawTotalTokens += raw;
      usage.cacheReadTokens += cacheRead;
    },
    stop(reason: DelegationStopReason, message?: string) { stopReason = reason; stopMessage = message; },
    snapshot() { return { ...budget, usage: { ...usage, elapsedMs: now() - startedAt },
      stopReason, stopMessage, handoffRequested, handoffRequestStarted, handoffReason }; } };
}
