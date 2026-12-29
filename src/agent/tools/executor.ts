/**
 * Tool Executor - Unified tool execution wrapper.
 *
 * Adds:
 * - Timeout protection (tools that hang would otherwise stall the turn).
 * - Optional retry for tools explicitly marked `idempotent`.
 *
 * Pi-agent contract (from `AgentTool.execute` docstring): "Throw on failure
 * instead of encoding errors in `content`." Pi-agent turns thrown errors into
 * `tool_execution_end` events with `isError=true`, which feeds the loop guard,
 * error tracker, and error-pattern matcher. This wrapper therefore re-throws
 * instead of synthesising fake-success results.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type {
  AgentTool,
  AgentToolResult,
  AgentToolUpdateCallback,
} from '@earendil-works/pi-agent-core';
import { toolPolicyIds } from '../orchestration/agent-turn-policy.js';
import { commandTimeout } from '../commands/command-registry.js';
import { createLogger } from '../../utils/logger.js';
import {
  hasRegisteredRuntimeSecrets,
  redactSensitiveOutput,
  registerRuntimeSecret,
  scrubRuntimeSecrets,
} from '../../utils/logger/redact.js';
import {
  getEmbeddedSecretConversationId,
  getEmbeddedSecretRestorer,
  type ConsumedSecretRefValue,
  type EmbeddedSecretConsumer,
  type EmbeddedSecretRestorer,
} from '../embedded/execution-context.js';
import {
  DEFAULT_TOOL_EXECUTION_TIMEOUT_MS,
  executeWithTimeout,
  TimeoutError,
} from '../lifecycle/timeout-wrapper.js';
import { withRetry } from '../../infra/retry.js';
import type { ToolMutationScope, XopcToolMetadata } from './metadata.js';
import { ToolConcurrencyController, resolveToolLockMode } from './concurrency.js';
import type { ToolConcurrencyController as ToolConcurrencyControllerType } from './concurrency.js';
import {
  checkToolLoopBeforeExecute,
  isNormalizedToolResultError,
  recordToolLoopFailure,
  recordToolLoopResultFailure,
  recordToolLoopSuccess,
  ToolLoopCircuitOpenError,
} from './tool-loop-breaker.js';

const log = createLogger('ToolExecutor');

const SECRET_REF_SCAN_PATTERN = /secret-ref:[0-9a-f]{32}/g;
const EXACT_SECRET_REF_PATTERN = /^secret-ref:[0-9a-f]{32}$/;

/** Tools that handle metadata/planning/messaging/memory and must never consume one-use `secret-ref:<32hex>` handles. */
const NON_SECRET_CONSUMING_TOOLS = new Set([
  'request_secret',
  'clarify',
  'delegate_task',
  'delegate_subagent',
  'wait_async',
  'send_message',
  'update_plan',
  'memory_write',
]);

export type ConsumedSecretRef = ConsumedSecretRefValue;
export type SecretRefConsumer = EmbeddedSecretConsumer;
export type SecretRefRestorer = EmbeddedSecretRestorer;

export interface SecretRefInjectionInfo {
  sensitive: boolean;
  origin?: string;
}

interface SecretInjectionScope {
  readonly paths: ReadonlyMap<string, SecretRefInjectionInfo>;
  readonly unusedPaths: Set<string>;
  unusedAll: boolean;
}

const secretInjectionStorage = new AsyncLocalStorage<SecretInjectionScope>();

/** Look up verified `secret-ref` injection metadata for an exact parameter path (e.g. `value` or `steps[2].value`). */
export function getSecretRefInjection(path: string): SecretRefInjectionInfo | undefined {
  return secretInjectionStorage.getStore()?.paths.get(path);
}

/**
 * Signal that injected secret-ref values at the specified parameter paths (or `'all'`) were
 * never dispatched to any external target (e.g. pre-flight validation/stale-revision rejection),
 * allowing the executor to restore those unused handles cleanly.
 */
export function markSecretRefsUnused(paths: 'all' | readonly string[]): void {
  const scope = secretInjectionStorage.getStore();
  if (!scope) return;
  if (paths === 'all') {
    scope.unusedAll = true;
    return;
  }
  for (const path of paths) {
    scope.unusedPaths.add(path);
  }
}

export interface ToolExecutorConfig {
  /** Default per-tool timeout when the tool does not declare its own `timeoutMs`. */
  defaultTimeoutMs: number;

  /** Per-session policy resolved from global defaults and agent overrides. */
  resolveTimeoutMs?: (toolName: string) => number | undefined;

  /** Max retry attempts for tools opted into retry via `idempotent: true`. */
  maxRetries: number;
  /** Initial backoff between retries (passed straight to `withRetry`). */
  retryDelayMs: number;

  /** Master switches; default both on so the wrapper is still effective. */
  enableTimeout: boolean;
  enableRetry: boolean;

  /** One-use `secret-ref:<32hex>` consumer for `delivery: 'tool'` secret injection. */
  consumeSecretRef?: SecretRefConsumer;
  /** Optional restorer invoked only when a tool marks injected `secret-ref` paths unused pre-flight. */
  restoreSecretRef?: SecretRefRestorer;
  /** Conversation scope resolver for secret ref validation. */
  getSecretConversationId?: () => string | undefined;
  /** Optional hook invoked after a state-mutating tool executes (drives Cloud Cell RPO sync). */
  onToolMutatedState?: (info: { toolName: string; mutationScope: ToolMutationScope }) => void;
}

const STATE_MUTATING_TOOL_NAMES = new Set<string>([
  'write_file',
  'apply_patch',
  'exec_command',
  'skill_manage',
  'mcp_setup',
  'image_generate',
  'tts',
  'music_generation',
  'create_share',
]);

export function shouldNotifyStateMutation(tool: AgentTool<any, any>): boolean {
  const meta = tool as AgentTool<any, any> & XopcToolMetadata;
  if (meta.mutatesWorkspace === true && meta.mutationScope === 'workspace') return true;
  if (meta.mutationScope === 'unknown') return true;
  return STATE_MUTATING_TOOL_NAMES.has(tool.name);
}

function notifyToolStateMutation(
  tool: AgentTool<any, any>,
  onToolMutatedState: ToolExecutorConfig['onToolMutatedState'],
): void {
  if (!onToolMutatedState || !shouldNotifyStateMutation(tool)) return;
  const scope = (tool as AgentTool<any, any> & XopcToolMetadata).mutationScope ?? 'unknown';
  try {
    onToolMutatedState({ toolName: tool.name, mutationScope: scope });
  } catch {
    /* never break tool execution on state-dirty notification */
  }
}

const DEFAULT_CONFIG: ToolExecutorConfig = {
  defaultTimeoutMs: DEFAULT_TOOL_EXECUTION_TIMEOUT_MS,
  maxRetries: 2,
  retryDelayMs: 1000,
  enableTimeout: true,
  enableRetry: true,
};

/**
 * Optional xopc-side hints that any tool may attach. They are not part of the
 * pi-agent `AgentTool` contract; the wrapper reads them via structural typing.
 *
 * - `timeoutMs`: per-tool override of the default execution timeout.
 * - `idempotent`: marks a tool as safe to retry. The wrapper retries only
 *   tools that opt in — write/edit-like tools must leave this `false`.
 */
export interface XopcToolHints extends XopcToolMetadata {
  timeoutMs?: number;
}

function readToolHints(tool: AgentTool<any, any>): XopcToolHints {
  const t = tool as AgentTool<any, any> & XopcToolHints;
  return {
    timeoutMs: typeof t.timeoutMs === 'number' && t.timeoutMs > 0 ? t.timeoutMs : undefined,
    idempotent: t.idempotent === true,
  };
}

function resolveTimeoutMs(tool: AgentTool<any, any>, config: ToolExecutorConfig, args: unknown): number {
  const timeouts = toolPolicyIds(tool.name, args).flatMap(id => {
    const ms = config.resolveTimeoutMs?.(id);
    return ms && ms > 0 ? [ms] : [];
  });
  return timeouts.length ? Math.min(...timeouts) : readToolHints(tool).timeoutMs ?? config.defaultTimeoutMs;
}

function collectSecretRefs(value: unknown, refs: Set<string>, seen = new Set<object>()): void {
  if (typeof value === 'string') {
    for (const match of value.matchAll(SECRET_REF_SCAN_PATTERN)) {
      refs.add(match[0]);
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (value instanceof Uint8Array || value instanceof Date || value instanceof RegExp) return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSecretRefs(item, refs, seen);
    }
    return;
  }
  for (const val of Object.values(value as Record<string, unknown>)) {
    collectSecretRefs(val, refs, seen);
  }
}

function replaceSecretRefsCopyOnWrite<T>(
  value: T,
  resolved: ReadonlyMap<string, { value: string; sensitive: boolean; origin?: string; savedAt?: number }>,
  injectedPaths: Map<string, SecretRefInjectionInfo>,
  refToPaths: Map<string, Set<string>>,
  path = '',
  seen = new WeakMap<object, unknown>(),
): T {
  const recordRefPath = (ref: string, targetPath: string) => {
    let set = refToPaths.get(ref);
    if (!set) {
      set = new Set<string>();
      refToPaths.set(ref, set);
    }
    set.add(targetPath);
  };
  if (typeof value === 'string') {
    if (!value.includes('secret-ref:')) return value;
    if (EXACT_SECRET_REF_PATTERN.test(value)) {
      const exact = resolved.get(value);
      if (exact) {
        if (path) {
          injectedPaths.set(path, {
            sensitive: exact.sensitive,
            ...(exact.origin ? { origin: exact.origin } : {}),
          });
        }
        recordRefPath(value, path || '__root__');
        return exact.value as unknown as T;
      }
    }
    const replaced = value.replace(SECRET_REF_SCAN_PATTERN, (match) => {
      const found = resolved.get(match);
      if (found) {
        if (path) {
          const prev = injectedPaths.get(path);
          injectedPaths.set(path, {
            sensitive: (prev?.sensitive ?? false) || found.sensitive,
            ...(found.origin ? { origin: found.origin } : prev?.origin ? { origin: prev.origin } : {}),
          });
        }
        recordRefPath(match, path || '__root__');
        return found.value;
      }
      return match;
    });
    return replaced as unknown as T;
  }
  if (!value || typeof value !== 'object') return value;
  if (value instanceof Uint8Array || value instanceof Date || value instanceof RegExp) return value;
  if (seen.has(value)) return seen.get(value) as T;

  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item, idx) => {
      const itemPath = path ? `${path}[${idx}]` : `[${idx}]`;
      const next = replaceSecretRefsCopyOnWrite(item, resolved, injectedPaths, refToPaths, itemPath, seen);
      if (next !== item) changed = true;
      return next;
    });
    const finalVal = (changed ? out : value) as unknown as T;
    seen.set(value, finalVal);
    return finalVal;
  }

  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const childPath = path ? `${path}.${k}` : k;
    const next = replaceSecretRefsCopyOnWrite(v, resolved, injectedPaths, refToPaths, childPath, seen);
    if (next !== v) changed = true;
    out[k] = next;
  }
  const finalObj = (changed ? out : value) as T;
  seen.set(value, finalObj);
  return finalObj;
}

function scrubStringWithSecrets(text: string, consumedSecrets: readonly string[]): string {
  if (!text) return text;
  if (consumedSecrets.length > 0) {
    const sorted = [...new Set(consumedSecrets)].sort((a, b) => b.length - a.length);
    let out = text;
    for (const secret of sorted) {
      if (secret && out.includes(secret)) {
        out = out.split(secret).join('[REDACTED]');
      }
    }
    return redactSensitiveOutput(out);
  }
  return hasRegisteredRuntimeSecrets() ? scrubRuntimeSecrets(text) : text;
}

export function scrubToolOutputValue<T>(
  value: T,
  consumedSecrets: readonly string[] = [],
  seen = new WeakMap<object, unknown>(),
): T {
  if (consumedSecrets.length === 0 && !hasRegisteredRuntimeSecrets()) {
    return value;
  }
  if (typeof value === 'string') {
    return scrubStringWithSecrets(value, consumedSecrets) as unknown as T;
  }
  if (!value || typeof value !== 'object') return value;
  if (value instanceof Uint8Array || value instanceof Date || value instanceof RegExp) return value;
  if (seen.has(value)) return seen.get(value) as T;

  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = scrubToolOutputValue(item, consumedSecrets, seen);
      if (next !== item) changed = true;
      return next;
    });
    const finalArr = (changed ? out : value) as unknown as T;
    seen.set(value, finalArr);
    return finalArr;
  }

  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const next = scrubToolOutputValue(v, consumedSecrets, seen);
    if (next !== v) changed = true;
    out[k] = next;
  }
  const finalObj = (changed ? out : value) as T;
  seen.set(value, finalObj);
  return finalObj;
}

function sanitizeErrorValue(
  value: unknown,
  consumedSecrets: readonly string[],
  seen: WeakMap<object, unknown>,
): unknown {
  if (typeof value === 'string') {
    return scrubStringWithSecrets(value, consumedSecrets);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    const str = value.toString('utf8');
    const scrubbed = scrubStringWithSecrets(str, consumedSecrets);
    return scrubbed !== str ? Buffer.from(scrubbed, 'utf8') : value;
  }
  if (value instanceof Uint8Array) {
    const str = new TextDecoder().decode(value);
    const scrubbed = scrubStringWithSecrets(str, consumedSecrets);
    return scrubbed !== str ? new TextEncoder().encode(scrubbed) : value;
  }
  if (value instanceof ArrayBuffer) {
    const str = new TextDecoder().decode(value);
    const scrubbed = scrubStringWithSecrets(str, consumedSecrets);
    return scrubbed !== str ? new TextEncoder().encode(scrubbed).buffer : value;
  }
  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const str = new TextDecoder().decode(bytes);
    const scrubbed = scrubStringWithSecrets(str, consumedSecrets);
    return scrubbed !== str ? new TextEncoder().encode(scrubbed) : value;
  }
  if (value instanceof Date || value instanceof RegExp) {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (value instanceof Error) {
    return sanitizeThrownError(value, consumedSecrets, seen);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const item of value) {
      out.push(sanitizeErrorValue(item, consumedSecrets, seen));
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = sanitizeErrorValue(v, consumedSecrets, seen);
  }
  return out;
}

function sanitizeThrownError(
  error: unknown,
  consumedSecrets: readonly string[],
  seen = new WeakMap<object, unknown>(),
): Error {
  if (!(error instanceof Error)) {
    const rawMessage =
      typeof error === 'string'
        ? error
        : error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
          ? (error as { message: string }).message
          : String(error);
    return new Error(scrubStringWithSecrets(rawMessage, consumedSecrets));
  }
  if (seen.has(error)) {
    return seen.get(error) as Error;
  }
  const safeMessage = scrubStringWithSecrets(error.message, consumedSecrets);
  const sanitized: Error =
    error instanceof AggregateError
      ? new AggregateError([], safeMessage)
      : new Error(safeMessage);
  seen.set(error, sanitized);

  if (error.name && error.name !== 'Error' && !(error instanceof AggregateError)) {
    sanitized.name = scrubStringWithSecrets(error.name, consumedSecrets);
  }
  if (typeof error.stack === 'string') {
    sanitized.stack = scrubStringWithSecrets(error.stack, consumedSecrets);
  }
  if ('cause' in error && error.cause !== undefined) {
    (sanitized as Error & { cause?: unknown }).cause = sanitizeErrorValue(error.cause, consumedSecrets, seen);
  }
  if (error instanceof AggregateError) {
    (sanitized as AggregateError).errors = error.errors.map((inner) =>
      sanitizeErrorValue(inner, consumedSecrets, seen),
    );
  }
  for (const [k, v] of Object.entries(error as unknown as Record<string, unknown>)) {
    if (k === 'message' || k === 'stack' || k === 'cause' || k === 'errors' || k === 'name') continue;
    (sanitized as unknown as Record<string, unknown>)[k] = sanitizeErrorValue(v, consumedSecrets, seen);
  }
  return sanitized;
}

export function isCloudEgressProxyActive(env: NodeJS.ProcessEnv = process.env): boolean {
  return (
    env.XOPC_CLOUD_CELL === 'true'
    && Boolean((env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy)?.trim())
  );
}

function isSecretNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  return code === 'not_found';
}

/**
 * Resolve one-use `secret-ref:<32hex>` handles in `params` (copy-on-write, never mutating `params`),
 * scrub `onUpdate` partial outputs, final tool results, and thrown error messages.
 *
 * When running inside a Hosted Cloud Cell routed through the external L7 Egress Proxy
 * (`XOPC_CLOUD_CELL=true` + `HTTP(S)_PROXY`), handles that are not staged locally in the Cell
 * are passed through untouched so `xopc-egress-proxy` performs domain-bound wire substitution
 * without plaintext ever entering the Cell.
 */
export async function executeWithSecretProtection<TResult, TDetails>(
  toolName: string,
  params: any,
  onUpdate: AgentToolUpdateCallback<TDetails> | undefined,
  operation: (
    resolvedParams: any,
    wrappedOnUpdate: AgentToolUpdateCallback<TDetails> | undefined,
  ) => Promise<TResult>,
  config: Pick<ToolExecutorConfig, 'consumeSecretRef' | 'restoreSecretRef' | 'getSecretConversationId'> = {},
): Promise<TResult> {
  const consumedSecrets: string[] = [];
  const injectedPaths = new Map<string, SecretRefInjectionInfo>();
  const refToPaths = new Map<string, Set<string>>();
  const consumedMetadata = new Map<string, { conversationId: string; metadata: ConsumedSecretRef }>();
  let executionParams = params;
  const egressProxyActive = isCloudEgressProxyActive();

  if (!NON_SECRET_CONSUMING_TOOLS.has(toolName)) {
    const refs = new Set<string>();
    collectSecretRefs(params, refs);
    if (refs.size > 0) {
      const conversationId = config.getSecretConversationId?.() ?? getEmbeddedSecretConversationId();
      if (!conversationId || !config.consumeSecretRef) {
        if (!egressProxyActive) {
          throw new Error(
            `Cannot resolve secret reference for tool '${toolName}' without an active secret consumer`,
          );
        }
      } else {
        const resolvedRefs = new Map<string, { value: string; sensitive: boolean; origin?: string; savedAt?: number }>();
        for (const ref of refs) {
          let raw: string | ConsumedSecretRef;
          try {
            raw = await config.consumeSecretRef({ ref, conversationId });
          } catch (err) {
            if (egressProxyActive && isSecretNotFoundError(err)) {
              // Vault-managed handle: leave `secret-ref:<32hex>` intact for external L7 Egress Proxy substitution.
              continue;
            }
            throw err;
          }
          const normalized = typeof raw === 'string'
            ? { value: raw, sensitive: true }
            : {
                value: raw.value,
                sensitive: raw.sensitive !== false,
                ...(raw.origin ? { origin: raw.origin } : {}),
                ...(typeof raw.savedAt === 'number' ? { savedAt: raw.savedAt } : {}),
              };
          if (normalized.sensitive) {
            registerRuntimeSecret(normalized.value);
            consumedSecrets.push(normalized.value);
          }
          resolvedRefs.set(ref, normalized);
          consumedMetadata.set(ref, { conversationId, metadata: normalized });
        }
        if (resolvedRefs.size > 0) {
          executionParams = replaceSecretRefsCopyOnWrite(params, resolvedRefs, injectedPaths, refToPaths);
        }
      }
    }
  }

  const wrappedOnUpdate: AgentToolUpdateCallback<TDetails> | undefined = onUpdate
    ? (partialResult) => {
        const safePartial =
          consumedSecrets.length > 0 || hasRegisteredRuntimeSecrets()
            ? scrubToolOutputValue(partialResult, consumedSecrets)
            : partialResult;
        onUpdate(safePartial);
      }
    : undefined;

  const scope: SecretInjectionScope | undefined = injectedPaths.size > 0
    ? { paths: injectedPaths, unusedPaths: new Set<string>(), unusedAll: false }
    : undefined;

  const restoreUnusedIfNeeded = async () => {
    if (!scope || consumedMetadata.size === 0) return;
    const restorer = config.restoreSecretRef ?? getEmbeddedSecretRestorer();
    if (!restorer) return;
    if (!scope.unusedAll && scope.unusedPaths.size === 0) return;
    for (const [ref, entry] of consumedMetadata) {
      const paths = refToPaths.get(ref);
      const shouldRestore = scope.unusedAll
        || (Boolean(paths && paths.size > 0) && [...paths!].every((p) => scope.unusedPaths.has(p)));
      if (!shouldRestore) continue;
      await restorer({ ref, conversationId: entry.conversationId, metadata: entry.metadata }).catch((err) => {
        log.warn({ err, tool: toolName }, 'Failed to restore unused secret reference');
      });
    }
  };

  try {
    const runOp = () => operation(executionParams, wrappedOnUpdate);
    const result = scope
      ? await secretInjectionStorage.run(scope, runOp)
      : await runOp();
    await restoreUnusedIfNeeded();
    return consumedSecrets.length > 0 || hasRegisteredRuntimeSecrets()
      ? scrubToolOutputValue(result, consumedSecrets)
      : result;
  } catch (error) {
    await restoreUnusedIfNeeded();
    if (error instanceof TimeoutError) {
      throw error;
    }
    if (consumedSecrets.length > 0 || hasRegisteredRuntimeSecrets()) {
      throw sanitizeThrownError(error, consumedSecrets);
    }
    throw error;
  }
}

/**
 * Execute tool with timeout (always) and retry (only for idempotent tools).
 * Re-throws on failure so pi-agent records `isError=true`.
 */
export async function executeToolWithProtection<TDetails>(
  tool: AgentTool<any, TDetails>,
  toolCallId: string,
  params: any,
  signal?: AbortSignal,
  onUpdate?: AgentToolUpdateCallback<TDetails>,
  config: Partial<ToolExecutorConfig> = {},
): Promise<AgentToolResult<TDetails>> {
  const fullConfig = { ...DEFAULT_CONFIG, ...config };
  const toolName = tool.name;
  const hints = readToolHints(tool);

  checkToolLoopBeforeExecute(toolName, params, toolCallId);

  const startTime = Date.now();
  try {
    const result = await executeWithSecretProtection(
      toolName,
      params,
      onUpdate,
      async (resolvedParams, wrappedOnUpdate) => {
        const runOnce = (): Promise<AgentToolResult<TDetails>> => {
          const controller = new AbortController();
          const onParentAbort = () => controller.abort(signal?.reason);
          if (signal?.aborted) onParentAbort();
          else signal?.addEventListener('abort', onParentAbort, { once: true });

          const policyDeadline = fullConfig.resolveTimeoutMs?.(toolName);
          const commandDeadlineField = toolName === 'exec_command' && (!resolvedParams?.action || resolvedParams.action === 'run')
            ? 'timeoutMs'
            : undefined;
          const executionParams = commandDeadlineField && policyDeadline
            ? {
                ...resolvedParams,
                [commandDeadlineField]: Math.min(commandTimeout(resolvedParams[commandDeadlineField]), policyDeadline),
              }
            : resolvedParams;
          const execute = () => tool.execute(toolCallId, executionParams, controller.signal, wrappedOnUpdate);
          // The command registry owns its deadline and waits for the process tree to exit.
          const execResult = fullConfig.enableTimeout && toolName !== 'exec_command'
            ? executeWithTimeout(execute, {
                toolName,
                timeoutMs: resolveTimeoutMs(tool, fullConfig, resolvedParams),
                description: `Executing ${toolName}`,
                signal,
                onTimeout: (error) => controller.abort(error),
              })
            : execute();
          return execResult.finally(() => signal?.removeEventListener('abort', onParentAbort));
        };

        let operation: () => Promise<AgentToolResult<TDetails>> = runOnce;

        const shouldRetry = fullConfig.enableRetry && fullConfig.maxRetries > 0 && hints.idempotent;
        if (shouldRetry) {
          const inner = operation;
          operation = () =>
            withRetry(inner, {
              attempts: fullConfig.maxRetries + 1,
              minDelayMs: fullConfig.retryDelayMs,
              shouldRetry: (error) => !signal?.aborted && (error as { name?: unknown })?.name !== 'AbortError',
              onRetry: (info) => {
                log.warn(
                  { tool: toolName, attempt: info.attempt, delayMs: info.delayMs, error: info.error },
                  'Tool execution failed, retrying (idempotent)',
                );
              },
            });
        }

        return operation();
      },
      {
        consumeSecretRef: fullConfig.consumeSecretRef,
        restoreSecretRef: fullConfig.restoreSecretRef,
        getSecretConversationId: fullConfig.getSecretConversationId,
      },
    );
    if (isNormalizedToolResultError(result)) {
      const errorText = Array.isArray(result.content)
        ? result.content
            .filter((part): part is { type: 'text'; text: string } => part?.type === 'text' && typeof part.text === 'string')
            .map((part) => part.text)
            .join('\n')
        : '';
      const loopHint = recordToolLoopResultFailure(toolName, params, errorText, toolCallId);
      if (loopHint && Array.isArray(result.content)) {
        result.content = [...result.content, { type: 'text', text: loopHint.trim() }];
      }
    } else {
      recordToolLoopSuccess(toolName, params);
    }
    notifyToolStateMutation(tool, fullConfig.onToolMutatedState);
    log.debug(
      { tool: toolName, durationMs: Date.now() - startTime, success: true },
      'Tool execution completed',
    );
    return result;
  } catch (error) {
    const durationMs = Date.now() - startTime;

    if (error instanceof ToolLoopCircuitOpenError) {
      throw error;
    }

    // Shell/unknown-scope tools can leave partial writes on disk before failing or timing out.
    if ((tool as AgentTool<any, any> & XopcToolMetadata).mutationScope === 'unknown' || toolName === 'exec_command') {
      notifyToolStateMutation(tool, fullConfig.onToolMutatedState);
    }

    if (error instanceof TimeoutError) {
      log.error(
        { tool: toolName, timeoutMs: error.timeoutMs, durationMs },
        'Tool execution timed out',
      );
      const timeoutErr = new Error(`Tool '${toolName}' timed out after ${error.timeoutMs}ms`, { cause: error });
      throw recordToolLoopFailure(toolName, params, timeoutErr, toolCallId);
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    log.error(
      { tool: toolName, error: errorMessage, durationMs },
      'Tool execution failed',
    );
    const wrappedErr = error instanceof Error ? error : new Error(errorMessage);
    throw recordToolLoopFailure(toolName, params, wrappedErr, toolCallId);
  }
}

/**
 * Wrap a single tool with the protection pipeline. Preserves the original
 * `execute` signature so streaming `signal` / `onUpdate` reach the tool.
 */
export function wrapToolWithProtection<TDetails>(
  tool: AgentTool<any, TDetails>,
  config?: Partial<ToolExecutorConfig>,
  concurrency?: ToolConcurrencyControllerType,
): AgentTool<any, TDetails> {
  const defaultLockMode = resolveToolLockMode(tool);
  const hasDynamicLock = typeof (tool as XopcToolMetadata).resolveLockMode === 'function';
  return {
    ...tool,
    async execute(
      toolCallId: string,
      params: any,
      signal?: AbortSignal,
      onUpdate?: AgentToolUpdateCallback<TDetails>,
    ): Promise<AgentToolResult<TDetails>> {
      const lockMode = hasDynamicLock ? resolveToolLockMode(tool, params) : defaultLockMode;
      const run = () => executeToolWithProtection(tool, toolCallId, params, signal, onUpdate, config);
      return concurrency ? concurrency.run(lockMode, run) : run();
    },
  } as AgentTool<any, TDetails>;
}

/**
 * Wrap a batch of tools with protection.
 */
export function wrapToolsWithProtection(
  tools: AgentTool<any, any>[],
  config?: Partial<ToolExecutorConfig>,
  concurrency = new ToolConcurrencyController(),
): AgentTool<any, any>[] {
  return tools.map((tool) => wrapToolWithProtection(tool, config, concurrency));
}

// Export configuration
export { DEFAULT_CONFIG as DEFAULT_TOOL_EXECUTOR_CONFIG };
