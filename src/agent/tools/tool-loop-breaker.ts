import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

import { ProviderUsageScopeError } from '../../providers/model-usage.js';
import { isCloudCreditBudgetExhausted } from '../../providers/xopc-cloud-credit-budget.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('ToolLoopBreaker');

export interface ToolLoopBreakerOptions {
  /** Consecutive identical failing calls before appending an explicit reflection/pivot instruction (default: 3). */
  identicalWarnThreshold?: number;
  /** Consecutive failures of the same tool name (even with varying args) before hard-breaking (default: 6). */
  sameToolBreakThreshold?: number;
}

interface ToolLoopBreakerState {
  readonly identicalWarnThreshold: number;
  readonly sameToolBreakThreshold: number;
  readonly identicalFailureStreaks: Map<string, number>;
  lastFailedToolName: string | null;
  consecutiveSameToolFailures: number;
}

const breakerStorage = new AsyncLocalStorage<ToolLoopBreakerState>();

export class ToolLoopCircuitOpenError extends Error {
  readonly code = 'tool_loop_circuit_open';
  constructor(
    readonly toolName: string,
    readonly consecutiveFailures: number,
    message: string,
  ) {
    super(message);
    this.name = 'ToolLoopCircuitOpenError';
  }
}

function stableStringify(value: unknown, depth = 0): string {
  if (depth > 8) return '"[max-depth]"';
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item, depth + 1)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k], depth + 1)}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function callSignature(toolName: string, params: unknown): string {
  const hash = createHash('sha256')
    .update(stableStringify(params))
    .digest('hex')
    .slice(0, 16);
  return `${toolName}:${hash}`;
}

/**
 * Run an agent turn inside an L1 tool loop circuit breaker scope.
 * Nested calls inherit the active scope.
 */
export function withToolLoopBreaker<T>(
  fn: () => T,
  options?: ToolLoopBreakerOptions,
): T {
  if (breakerStorage.getStore()) {
    return fn();
  }
  const state: ToolLoopBreakerState = {
    identicalWarnThreshold: Math.max(2, options?.identicalWarnThreshold ?? 3),
    sameToolBreakThreshold: Math.max(4, options?.sameToolBreakThreshold ?? 6),
    identicalFailureStreaks: new Map(),
    lastFailedToolName: null,
    consecutiveSameToolFailures: 0,
  };
  return breakerStorage.run(state, fn);
}

/**
 * Pre-execution check: throws `ToolLoopCircuitOpenError` BEFORE executing a tool
 * when the exact same call has already failed `identicalWarnThreshold` consecutive times,
 * or the same tool name has failed `sameToolBreakThreshold` consecutive times.
 */
export function checkToolLoopBeforeExecute(toolName: string, params: unknown): void {
  const state = breakerStorage.getStore();
  if (!state) return;

  const sig = callSignature(toolName, params);
  const identicalStreak = state.identicalFailureStreaks.get(sig) ?? 0;
  if (identicalStreak >= state.identicalWarnThreshold) {
    log.warn(
      { tool: toolName, consecutiveFailures: identicalStreak, mode: 'identical_args' },
      `Tool loop circuit opened for ${toolName} after ${identicalStreak} identical failures`,
    );
    throw new ToolLoopCircuitOpenError(
      toolName,
      identicalStreak,
      `tool_loop_circuit_open: Tool '${toolName}' was blocked before execution because the exact same call already failed ${identicalStreak} consecutive times. Stop retrying identical arguments — change your approach or explain the blocker to the user.`,
    );
  }

  if (
    state.lastFailedToolName === toolName
    && state.consecutiveSameToolFailures >= state.sameToolBreakThreshold
  ) {
    log.warn(
      { tool: toolName, consecutiveFailures: state.consecutiveSameToolFailures, mode: 'same_tool' },
      `Tool loop circuit opened for ${toolName} after ${state.consecutiveSameToolFailures} consecutive tool failures`,
    );
    throw new ToolLoopCircuitOpenError(
      toolName,
      state.consecutiveSameToolFailures,
      `tool_loop_circuit_open: Tool '${toolName}' was blocked before execution after ${state.consecutiveSameToolFailures} consecutive failures in this turn. Pivot to a different tool or report the failure to the user.`,
    );
  }
}

export function recordToolLoopSuccess(toolName: string, params: unknown): void {
  const state = breakerStorage.getStore();
  if (!state) return;

  state.identicalFailureStreaks.delete(callSignature(toolName, params));
  if (state.lastFailedToolName === toolName) {
    state.lastFailedToolName = null;
    state.consecutiveSameToolFailures = 0;
  }
}

export function recordToolLoopFailure(toolName: string, params: unknown, error: Error): Error {
  const state = breakerStorage.getStore();
  if (!state) return error;
  if (
    error instanceof ToolLoopCircuitOpenError
    || error instanceof ProviderUsageScopeError
    || error.name === 'AbortError'
    || isCloudCreditBudgetExhausted(error.message)
  ) {
    return error;
  }

  const sig = callSignature(toolName, params);
  const nextIdentical = (state.identicalFailureStreaks.get(sig) ?? 0) + 1;
  state.identicalFailureStreaks.set(sig, nextIdentical);

  if (state.lastFailedToolName === toolName) {
    state.consecutiveSameToolFailures += 1;
  } else {
    state.lastFailedToolName = toolName;
    state.consecutiveSameToolFailures = 1;
  }

  const attachHint = (hint: string): Error => {
    if (error.message.includes('[Loop Guard]')) return error;
    const augmented = new Error(`${error.message}${hint}`, { cause: error });
    augmented.name = error.name;
    Object.assign(augmented, error);
    return augmented;
  };

  if (nextIdentical >= state.identicalWarnThreshold) {
    return attachHint(
      `\n[Loop Guard] Tool '${toolName}' has failed ${nextIdentical} consecutive times with identical arguments. Do NOT retry the same call again (the next identical attempt will be blocked) — inspect the error, change approach, or inform the user.`,
    );
  }
  if (state.consecutiveSameToolFailures === state.sameToolBreakThreshold - 1) {
    return attachHint(
      `\n[Loop Guard] Tool '${toolName}' has failed ${state.consecutiveSameToolFailures} times in a row. Reconsider your strategy before retrying.`,
    );
  }

  return error;
}
