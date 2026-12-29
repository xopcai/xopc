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
  readonly identicalFailureStreaks: Map<string, { count: number; lastErrorHash: string }>;
  readonly recordedToolCallIds: Set<string>;
  lastFailedToolName: string | null;
  consecutiveSameToolFailures: number;
}

const SENSITIVE_ARG_KEY_RE = /(?:pass(?:word|wd)?|secret|token|api[-_]?key|auth(?:orization)?|cookie|credential|private[-_]?key)/i;
const MAX_ARG_PREVIEW_CHARS = 400;
const MAX_ERROR_PREVIEW_CHARS = 240;

function sanitizeForPreview(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[…]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > 160 ? `${value.slice(0, 160)}…` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    const items = value.slice(0, 8).map((item) => sanitizeForPreview(item, depth + 1));
    if (value.length > 8) items.push(`…(+${value.length - 8})`);
    return items;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>).slice(0, 16);
    for (const [key, entry] of entries) {
      out[key] = SENSITIVE_ARG_KEY_RE.test(key) ? '[redacted]' : sanitizeForPreview(entry, depth + 1);
    }
    return out;
  }
  return String(value);
}

/** Compact, secret-redacted JSON preview of the exact arguments received by a tool. */
export function formatReceivedArgumentsPreview(params: unknown): string {
  try {
    const raw = JSON.stringify(sanitizeForPreview(params));
    if (!raw) return 'undefined';
    return raw.length > MAX_ARG_PREVIEW_CHARS ? `${raw.slice(0, MAX_ARG_PREVIEW_CHARS)}…` : raw;
  } catch {
    return '[unserializable arguments]';
  }
}

function normalizeErrorHash(errorText: string): string {
  const normalized = errorText
    .replace(/\[Loop Guard\][\s\S]*$/m, '')
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, '<ts>')
    .replace(/\b\d+\s*ms\b/gi, '<ms>')
    .trim();
  return createHash('sha256').update(normalized).digest('hex').slice(0, 16);
}

function formatErrorPreview(errorText: string): string {
  const cleaned = errorText.replace(/\[Loop Guard\][\s\S]*$/m, '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return '(empty error)';
  return cleaned.length > MAX_ERROR_PREVIEW_CHARS ? `${cleaned.slice(0, MAX_ERROR_PREVIEW_CHARS)}…` : cleaned;
}

/** Returns true when a non-throwing tool result represents a structured execution failure. */
export function isNormalizedToolResultError(result: unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  const details = (result as { details?: unknown }).details;
  if (!details || typeof details !== 'object') return false;
  const rec = details as { status?: unknown; ok?: unknown; exitCode?: unknown; kind?: unknown; error?: unknown };
  // Suspension/pause results are expected control-flow handoffs, not execution failures.
  if (
    rec.kind === 'browser_assistance_required'
    || rec.kind === 'browser_approval_waiting'
    || rec.error === 'browser_assistance_required'
    || rec.error === 'browser_approval_waiting'
    || rec.status === 'waiting'
  ) {
    return false;
  }
  if (rec.ok === false) return true;
  if (typeof rec.exitCode === 'number' && rec.exitCode !== 0) return true;
  if (typeof rec.status === 'string' && ['failed', 'timed_out', 'blocked', 'error'].includes(rec.status)) {
    return true;
  }
  return false;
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
    recordedToolCallIds: new Set(),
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
export function checkToolLoopBeforeExecute(toolName: string, params: unknown, toolCallId?: string): void {
  const state = breakerStorage.getStore();
  if (!state) return;

  const sig = callSignature(toolName, params);
  const identicalStreak = state.identicalFailureStreaks.get(sig)?.count ?? 0;
  if (identicalStreak >= state.identicalWarnThreshold) {
    if (toolCallId) state.recordedToolCallIds.add(toolCallId);
    const receivedPreview = formatReceivedArgumentsPreview(params);
    log.warn(
      { tool: toolName, consecutiveFailures: identicalStreak, mode: 'identical_args' },
      `Tool loop circuit opened for ${toolName} after ${identicalStreak} identical failures`,
    );
    throw new ToolLoopCircuitOpenError(
      toolName,
      identicalStreak,
      `tool_loop_circuit_open: Tool '${toolName}' was blocked before execution because the exact same call already failed ${identicalStreak} consecutive times (received arguments: ${receivedPreview}). Stop retrying identical arguments — change your approach or explain the blocker to the user.`,
    );
  }

  if (
    state.lastFailedToolName === toolName
    && state.consecutiveSameToolFailures >= state.sameToolBreakThreshold
  ) {
    if (toolCallId) state.recordedToolCallIds.add(toolCallId);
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

function recordFailureInternal(
  state: ToolLoopBreakerState,
  toolName: string,
  params: unknown,
  errorText: string,
  toolCallId?: string,
): string | null {
  if (toolCallId) {
    if (state.recordedToolCallIds.has(toolCallId)) return null;
    state.recordedToolCallIds.add(toolCallId);
  }

  const sig = callSignature(toolName, params);
  const errHash = normalizeErrorHash(errorText);
  const prev = state.identicalFailureStreaks.get(sig);
  const nextIdentical = prev && prev.lastErrorHash === errHash ? prev.count + 1 : 1;
  state.identicalFailureStreaks.set(sig, { count: nextIdentical, lastErrorHash: errHash });

  if (state.lastFailedToolName === toolName) {
    state.consecutiveSameToolFailures += 1;
  } else {
    state.lastFailedToolName = toolName;
    state.consecutiveSameToolFailures = 1;
  }

  if (nextIdentical >= state.identicalWarnThreshold) {
    const receivedPreview = formatReceivedArgumentsPreview(params);
    const errorPreview = formatErrorPreview(errorText);
    return `\n[Loop Guard] Tool '${toolName}' has failed ${nextIdentical} consecutive times with identical arguments and error. Received arguments: ${receivedPreview} | Error: ${errorPreview}. Do NOT retry the same call again (the next identical attempt will be blocked) — verify the arguments actually sent, change approach, or inform the user.`;
  }
  if (state.consecutiveSameToolFailures === state.sameToolBreakThreshold - 1) {
    const receivedPreview = formatReceivedArgumentsPreview(params);
    return `\n[Loop Guard] Tool '${toolName}' has failed ${state.consecutiveSameToolFailures} times in a row (last received arguments: ${receivedPreview}). Reconsider your strategy before retrying.`;
  }
  return null;
}

const NON_LOOP_ERROR_RE = /(?:^|\b)(?:tool_loop_circuit_open:|provider_usage_scope_denied|AbortError\b|aborted\b)/i;

/**
 * Record a structured non-throwing tool error result (e.g. `ok: false` or non-zero `exitCode`).
 * Returns a `[Loop Guard]` diagnostic hint (echoing received arguments) when a threshold is hit.
 */
export function recordToolLoopResultFailure(
  toolName: string,
  params: unknown,
  errorText: string,
  toolCallId?: string,
): string | null {
  const state = breakerStorage.getStore();
  if (!state) return null;
  if (isCloudCreditBudgetExhausted(errorText) || NON_LOOP_ERROR_RE.test(errorText)) return null;
  return recordFailureInternal(state, toolName, params, errorText, toolCallId);
}

export function recordToolLoopFailure(
  toolName: string,
  params: unknown,
  error: Error,
  toolCallId?: string,
): Error {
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

  const hint = recordFailureInternal(state, toolName, params, error.message, toolCallId);
  if (!hint || error.message.includes('[Loop Guard]')) return error;

  const augmented = new Error(`${error.message}${hint}`, { cause: error });
  augmented.name = error.name;
  Object.assign(augmented, error);
  return augmented;
}
